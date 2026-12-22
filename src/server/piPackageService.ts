import { DefaultPackageManager, SettingsManager } from "../piSdk.js";
import type { PiPackageInfo, PiPackageInstallableSuggestion, PiPackageMutationAction, PiPackageMutationResponse, PiPackageScope, PiPackagesResponse, PiPackageUpdatesResponse } from "../shared/apiTypes.js";
import { requireActiveAgentProfile, type ActiveAgentProfileProvider } from "./activeAgentProfileProvider.js";
import {
  defaultPiWebPackageRoot,
  isKnownAutoInstallablePiPackageId,
  resolveShippedPiPackagePath,
} from "./knownAutoInstallPiPackages.js";
import { KNOWN_PI_PACKAGES, type KnownPiPackage } from "./knownPiPackages.js";
import { resolveDeclaredPiPackageName } from "./piPackageIdentity.js";
import { PiPackageDismissalStore } from "./storage/piPackageDismissalStore.js";

export interface PiPackageManagerPort {
  listConfiguredPackages(): PiPackageInfo[];
  installAndPersist(source: string, options?: { local?: boolean }): Promise<void>;
  removeAndPersist(source: string, options?: { local?: boolean }): Promise<boolean>;
  update(source?: string): Promise<void>;
  checkForAvailableUpdates?(): Promise<PiPackageUpdatesResponse["updates"]>;
  flush?(): Promise<void>;
}

export interface PiPackageService {
  list(): Promise<PiPackagesResponse>;
  checkUpdates(): Promise<PiPackageUpdatesResponse>;
  install(source: string): Promise<PiPackageMutationResponse>;
  remove(source: string, scope?: PiPackageScope): Promise<PiPackageMutationResponse>;
  update(source?: string): Promise<PiPackageMutationResponse>;
}

export type PiPackageServiceForAgentDir = (agentDir: string) => PiPackageService;

/** Narrow seam for recording that a user dismissed (removed) a known auto-installable Pi package for a profile. */
export interface PiPackageDismissalTracker {
  dismiss(profileDir: string, packageId: string): Promise<void>;
}

/** Narrow seam for resolving an installed Pi package's declared identity from its installed path. */
export interface PiPackageIdentityResolver {
  resolveDeclaredName(installedPath: string): Promise<string | undefined>;
}

const noopDismissalTracker: PiPackageDismissalTracker = {
  dismiss: () => Promise.resolve(),
};

const defaultIdentityResolver: PiPackageIdentityResolver = {
  resolveDeclaredName: resolveDeclaredPiPackageName,
};

export class ActiveProfilePiPackageService implements PiPackageService {
  private mutationQueue: Promise<void> = Promise.resolve();
  private readonly inFlightUpdateChecks = new Map<string, Promise<PiPackageUpdatesResponse>>();

  constructor(
    private readonly activeAgentProfile: ActiveAgentProfileProvider,
    private readonly serviceForAgentDir: PiPackageServiceForAgentDir,
    private readonly dismissalTracker: PiPackageDismissalTracker = noopDismissalTracker,
    private readonly identityResolver: PiPackageIdentityResolver = defaultIdentityResolver,
    private readonly knownPackages: readonly KnownPiPackage[] = KNOWN_PI_PACKAGES,
    private readonly packageRoot: string = defaultPiWebPackageRoot(),
  ) {}

  async list(): Promise<PiPackagesResponse> {
    return await this.withActiveService(async (service) => this.withInstallableKnownPackages(await service.list()));
  }

  async checkUpdates(): Promise<PiPackageUpdatesResponse> {
    const { dir } = await requireActiveAgentProfile(this.activeAgentProfile);
    const existing = this.inFlightUpdateChecks.get(dir);
    if (existing !== undefined) return await existing;

    // Share Pi's network work across callers, even if a proxy stops waiting.
    const check = this.serviceForAgentDir(dir).checkUpdates();
    this.inFlightUpdateChecks.set(dir, check);
    try {
      return await check;
    } finally {
      this.inFlightUpdateChecks.delete(dir);
    }
  }

  install(source: string): Promise<PiPackageMutationResponse> {
    return this.enqueueMutation(async (service) => this.withInstallableKnownPackages(await service.install(source)));
  }

  remove(source: string, scope?: PiPackageScope): Promise<PiPackageMutationResponse> {
    return this.enqueueMutation(async (service, profileDir) => {
      const dismissedPackageId = await this.resolveKnownAutoInstallablePackageId(service, source, scope);
      const response = await service.remove(source, scope);
      if (dismissedPackageId !== undefined && response.removed === true) {
        await this.dismissalTracker.dismiss(profileDir, dismissedPackageId);
      }
      return this.withInstallableKnownPackages(response);
    });
  }

  update(source?: string): Promise<PiPackageMutationResponse> {
    return this.enqueueMutation(async (service) => this.withInstallableKnownPackages(await service.update(source)));
  }

  /**
   * Adds {@link PiPackagesResponse.installableKnownPackages} for every known
   * shipped package not already configured for the active profile, so Settings
   * can offer an explicit one-click (re)install without granting auto-install permission.
   */
  private async withInstallableKnownPackages<T extends PiPackagesResponse>(response: T): Promise<T> {
    if (this.knownPackages.length === 0) return response;
    const installedIds = new Set<string>();
    const packages: PiPackageInfo[] = [];
    for (const configured of response.packages) {
      const declaredName = configured.installedPath === undefined ? undefined
        : await this.identityResolver.resolveDeclaredName(configured.installedPath);
      if (declaredName === undefined) {
        packages.push(configured);
        continue;
      }
      installedIds.add(declaredName);
      const known = this.knownPackages.find(({ id }) => id === declaredName);
      packages.push({ ...configured, declaredName, ...(known && { label: known.label, description: known.description }) });
    }
    const installableKnownPackages: PiPackageInstallableSuggestion[] = this.knownPackages
      .filter((known) => !installedIds.has(known.id))
      .map((known) => ({
        id: known.id,
        label: known.label,
        description: known.description,
        source: resolveShippedPiPackagePath(known, this.packageRoot),
      }));
    return { ...response, packages, ...(installableKnownPackages.length > 0 && { installableKnownPackages }) };
  }

  /** Resolves the removed package's declared identity, if any, before the removal makes it unavailable. */
  private async resolveKnownAutoInstallablePackageId(
    service: PiPackageService,
    source: string,
    scope: PiPackageScope | undefined,
  ): Promise<string | undefined> {
    const effectiveScope = scope ?? "user";
    const { packages } = await service.list();
    const configured = packages.find((candidate) => candidate.source === source && candidate.scope === effectiveScope);
    if (configured?.installedPath === undefined) return undefined;

    const declaredName = await this.identityResolver.resolveDeclaredName(configured.installedPath);
    return declaredName !== undefined && isKnownAutoInstallablePiPackageId(declaredName) ? declaredName : undefined;
  }

  private enqueueMutation(
    operation: (service: PiPackageService, profileDir: string) => Promise<PiPackageMutationResponse>,
  ): Promise<PiPackageMutationResponse> {
    const queuedMutation = this.mutationQueue.then(() => this.withActiveService(operation));
    this.mutationQueue = queuedMutation.then(
      () => undefined,
      () => undefined,
    );
    return queuedMutation;
  }

  private async withActiveService<T>(operation: (service: PiPackageService, profileDir: string) => Promise<T>): Promise<T> {
    const profile = await requireActiveAgentProfile(this.activeAgentProfile);
    return await operation(this.serviceForAgentDir(profile.dir), profile.dir);
  }
}

export class DefaultPiPackageService implements PiPackageService {
  private mutationQueue: Promise<void> = Promise.resolve();

  constructor(private readonly manager: PiPackageManagerPort) {}

  list(): Promise<PiPackagesResponse> {
    return Promise.resolve({ packages: this.listPackages() });
  }

  async checkUpdates(): Promise<PiPackageUpdatesResponse> {
    if (this.manager.checkForAvailableUpdates === undefined) {
      throw new Error("This Pi version does not support checking for package updates");
    }
    const updates = await this.manager.checkForAvailableUpdates();
    return { updates: updates.map(({ source, scope }) => ({ source, scope })) };
  }

  install(source: string): Promise<PiPackageMutationResponse> {
    return this.enqueueMutation(async () => {
      await this.manager.installAndPersist(source);
      await this.flushSettings();
      return this.mutationResponse("install", { source });
    });
  }

  remove(source: string, scope: PiPackageScope = "user"): Promise<PiPackageMutationResponse> {
    return this.enqueueMutation(async () => {
      const removed = scope === "project"
        ? await this.manager.removeAndPersist(source, { local: true })
        : await this.manager.removeAndPersist(source);
      await this.flushSettings();
      return this.mutationResponse("remove", { source, scope, removed });
    });
  }

  update(source?: string): Promise<PiPackageMutationResponse> {
    return this.enqueueMutation(async () => {
      if (source === undefined) {
        await this.manager.update();
        await this.flushSettings();
        return this.mutationResponse("update", {});
      }

      await this.manager.update(source);
      await this.flushSettings();
      return this.mutationResponse("update", { source });
    });
  }

  private enqueueMutation<T>(operation: () => Promise<T>): Promise<T> {
    const queuedMutation = this.mutationQueue.then(operation);
    this.mutationQueue = queuedMutation.then(
      () => undefined,
      () => undefined,
    );
    return queuedMutation;
  }

  private mutationResponse(action: PiPackageMutationAction, metadata: Omit<PiPackageMutationResponse, "action" | "packages">): PiPackageMutationResponse {
    return { action, ...metadata, packages: this.listPackages() };
  }

  private async flushSettings(): Promise<void> {
    await this.manager.flush?.();
  }

  private listPackages(): PiPackageInfo[] {
    return this.manager.listConfiguredPackages().map((configuredPackage) => ({
      source: configuredPackage.source,
      scope: configuredPackage.scope,
      filtered: configuredPackage.filtered,
      ...(configuredPackage.installedPath === undefined ? {} : { installedPath: configuredPackage.installedPath }),
    }));
  }
}

export function createActiveProfilePiPackageService(
  activeAgentProfile: ActiveAgentProfileProvider,
  cwd = process.cwd(),
  dismissalTracker: PiPackageDismissalTracker = new PiPackageDismissalStore(),
): PiPackageService {
  return new ActiveProfilePiPackageService(activeAgentProfile, (agentDir) => createDefaultPiPackageService(cwd, agentDir), dismissalTracker);
}

export function createDefaultPiPackageService(cwd: string, agentDir: string): PiPackageService {
  const settingsManager = SettingsManager.create(cwd, agentDir);
  const manager = new DefaultPackageManager({ cwd, agentDir, settingsManager });
  return new DefaultPiPackageService({
    listConfiguredPackages: () => manager.listConfiguredPackages(),
    installAndPersist: (source, options) => manager.installAndPersist(source, options),
    removeAndPersist: async (source, options) => {
      const settings = options?.local === true ? settingsManager.getProjectSettings() : settingsManager.getGlobalSettings();
      const packages = settings.packages ?? [];
      const remaining = packages.filter((entry) => (typeof entry === "string" ? entry : entry.source) !== source);
      if (remaining.length === packages.length) return await manager.removeAndPersist(source, options);

      // The UI sends a configured source, whose relative paths are profile/project-relative,
      // not cwd-relative like the SDK's removeAndPersist input matching.
      await manager.remove(source, options);
      if (options?.local === true) settingsManager.setProjectPackages(remaining);
      else settingsManager.setPackages(remaining);
      return true;
    },
    update: (source) => manager.update(source),
    // Older Pi versions may lack the read-only check, while manual update still works.
    ...(typeof manager.checkForAvailableUpdates === "function" ? { checkForAvailableUpdates: () => manager.checkForAvailableUpdates() } : {}),
    flush: () => settingsManager.flush(),
  });
}
