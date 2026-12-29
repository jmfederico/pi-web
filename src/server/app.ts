import { existsSync } from "node:fs";
import { readFile } from "node:fs/promises";
import { parsePiWebEnvBoolean } from "../shared/configResolution.js";
import { requireHostAccess } from "../shared/hostAccess.js";
import { dirname, join, sep } from "node:path";
import { fileURLToPath } from "node:url";
import type { FastifyInstance, FastifyReply, FastifyServerOptions } from "fastify";
import { createHttpServer } from "./httpServer.js";
import fastifyCompress from "@fastify/compress";
import fastifyStatic from "@fastify/static";
import fastifyWebsocket from "@fastify/websocket";
import { ProjectStore } from "./storage/projectStore.js";
import { registerInstalledClientAssetRoutes } from "./installedClientAssetRoutes.js";
import { registerBrowserRequestGuard } from "./browserRequestGuard.js";
import { NavigationPreferenceStore } from "./storage/navigationPreferenceStore.js";
import { registerNavigationPreferenceRoutes } from "./navigationPreferenceRoutes.js";
import { ProjectService } from "./projects/projectService.js";
import type { WorkspaceCatalog } from "./workspaces/workspaceCatalog.js";
import { SessionDaemonWorkspaceCatalog } from "./workspaces/sessionDaemonWorkspaceCatalog.js";
import { sendWorkspaceRequestError } from "./workspaces/workspaceRouteErrors.js";
import { loadEffectiveProjectAttachmentsConfig, loadEffectiveProjectUploadsConfig } from "./workspaces/projectPiWebConfig.js";
import { listDirectorySuggestions } from "./projects/directorySuggestions.js";
import { resolveProjectWorktreeFolder } from "./projects/projectWorktreeFolder.js";
import { SessionDaemonClient } from "../sessiond/sessionDaemonClient.js";
import { loadServerPluginRecoveryConfig } from "../serverPluginRecovery.js";
import { registerSessionProxyRoutes, type SessionProxyDaemon } from "./sessiond/sessionProxyRoutes.js";
import { registerWorkspaceExplorerRoutes } from "./workspaceExplorerRoutes.js";
import { registerProjectTrustRoutes } from "./projectTrustRoutes.js";
import { registerWorkspaceDeletionRoutes } from "./workspaces/workspaceDeletionRoutes.js";
import { createFilePiWebConfigService, registerConfigRoutes, registerLocalMachineConfigRoutes, type PiWebConfigService } from "./configRoutes.js";
import { PiWebPluginManifestRuntimeError, PiWebPluginService } from "./piWebPluginService.js";
import { PiWebPluginCatalog } from "./piWebPluginCatalog.js";
import { PiWebThemeCatalog, readThemeSelection, registerThemeCatalogRoutes } from "./themeCatalog.js";
import { createThemeBootstrap, injectThemeBootstrap } from "./themeBootstrap.js";
import { effectiveAgentConfig } from "../config.js";
import { createActiveProfilePiPackageService, type PiPackageService } from "./piPackageService.js";
import { registerPiPackageRoutes } from "./piPackageRoutes.js";
import { createPiWebStatusCache, type PiWebStatusCache } from "./piWebStatusCache.js";
import { detectPiWebInstallation, getPiWebRuntime, getPiWebStatus, getPiWebVersionStatus } from "./piWebStatus.js";
import { createDeploymentFlavorResolver, deploymentHtmlForFlavor } from "./deploymentIdentity.js";
import { registerDeploymentIdentityAssetRoutes } from "./deploymentIdentityRoutes.js";
import type { PiWebDeploymentFlavor } from "./deploymentIdentity.js";
import {
  ActiveAgentProfileAccessError,
  requireActiveAgentProfile,
  SessionDaemonActiveAgentProfileProvider,
  type ActiveAgentProfileProvider,
} from "./activeAgentProfileProvider.js";
import { MachineService } from "./machines/machineService.js";
import { registerMachineRoutes } from "./machines/machineRoutes.js";
import { installationDisplayName } from "../shared/installationName.js";
import { registerMachineProxyRoutes } from "./machines/machineProxyRoutes.js";
import { registerPluginBackendChannelProxyRoutes } from "./plugins/pluginBackendChannelProxyRoutes.js";
import { installPluginBackendChannelWebSocketPayloadLimit } from "./webSocketBridge.js";
import { registerPluginBackendResourceProxyRoutes } from "./plugins/pluginBackendResourceProxyRoutes.js";
import { registerPairedPluginBackendProxyRoutes } from "./plugins/pluginBackendProxyRoutes.js";
import { proxyMachinePluginAsset, registerMachinePluginProxyRoutes } from "./machines/machinePluginProxyRoutes.js";
import type { Project, WorkspaceEffectiveConfig, WorkspaceProviderResolution } from "./types.js";

export interface AppDependencies extends Pick<FastifyServerOptions, "bodyLimit" | "logger"> {
  projects?: ProjectService;
  navigationPreferences?: Pick<NavigationPreferenceStore, "get" | "put">;
  workspaceCatalog?: WorkspaceCatalog;
  machines?: MachineService;
  sessionDaemon?: SessionProxyDaemon;
  agentProfileProvider?: ActiveAgentProfileProvider;
  piWebPlugins?: Pick<PiWebPluginService, "manifest" | "plugins" | "readAsset">;
  themeCatalog?: Pick<PiWebThemeCatalog, "themes" | "readAsset">;
  piPackages?: PiPackageService;
  piWebStatusCache?: PiWebStatusCache;
  config?: PiWebConfigService;
  clientDist?: string | false;
  /** Overrides deployment-flavor detection (dev/stable asset identity) in tests. */
  deploymentFlavor?: () => Promise<PiWebDeploymentFlavor>;
}

function registerLocalProjectRoutes(app: FastifyInstance, projects: ProjectService, workspaces: WorkspaceCatalog, prefix: string, config: Pick<PiWebConfigService, "read">): void {
  app.get(`${prefix}/projects`, async () => projects.list());

  app.get<{ Querystring: { q?: string } }>(`${prefix}/project-directories`, async (request, reply) => {
    try {
      return await listDirectorySuggestions(request.query.q ?? "");
    } catch (error) {
      return reply.code(400).send({ error: error instanceof Error ? error.message : String(error) });
    }
  });

  app.get<{ Params: { projectId: string } }>(`${prefix}/projects/:projectId/settings`, async (request, reply) => {
    try {
      const project = await projects.requireProject(request.params.projectId);
      return { project, worktreeFolder: resolveProjectWorktreeFolder(project, await config.read()) };
    } catch (error) {
      return sendWorkspaceRequestError(reply, error, 404);
    }
  });

  app.get<{ Params: { projectId: string } }>(`${prefix}/projects/:projectId/workspaces`, async (request, reply) => {
    try {
      const project = await projects.requireProject(request.params.projectId);
      return await resolveWorkspacesWithEffectiveConfig(project, workspaces, config);
    } catch (error) {
      return sendWorkspaceRequestError(reply, error, 404);
    }
  });
}

async function resolveWorkspacesWithEffectiveConfig(
  project: Project,
  workspaces: WorkspaceCatalog,
  config?: Pick<PiWebConfigService, "read">,
): Promise<WorkspaceProviderResolution> {
  const [resolution, effectiveConfig] = await Promise.all([
    workspaces.resolveProject(project.id),
    workspaceEffectiveConfig(project.path, config),
  ]);
  return {
    ...resolution,
    workspaces: resolution.workspaces.map((workspace) => ({ ...workspace, effectiveConfig })),
  };
}

async function workspaceEffectiveConfig(projectPath: string, config?: Pick<PiWebConfigService, "read">): Promise<WorkspaceEffectiveConfig> {
  const response = await config?.read();
  const globalConfig = response?.effectiveConfig ?? {};
  return {
    uploads: await loadEffectiveProjectUploadsConfig(projectPath, globalConfig, response?.enforcedSettings),
    attachments: await loadEffectiveProjectAttachmentsConfig(projectPath, globalConfig, response?.enforcedSettings),
  };
}

async function readEffectiveConfig(config: Pick<PiWebConfigService, "read">) {
  return (await config.read()).effectiveConfig;
}

async function desiredPluginAgentDir(
  profiles: ActiveAgentProfileProvider,
  config: Pick<PiWebConfigService, "read">,
): Promise<string> {
  try {
    return (await requireActiveAgentProfile(profiles)).dir;
  } catch (error) {
    if (!(error instanceof ActiveAgentProfileAccessError)) throw error;
    const desiredDir = (await config.read()).effectiveConfig.agent?.dir;
    if (desiredDir === undefined || desiredDir === "") throw error;
    return desiredDir;
  }
}

function invalidatePiWebStatusOnWrite(config: PiWebConfigService, statusCache: Pick<PiWebStatusCache, "invalidate">): PiWebConfigService {
  return {
    read: () => config.read(),
    write: async (nextConfig) => {
      const response = await config.write(nextConfig);
      statusCache.invalidate();
      return response;
    },
  };
}

async function withProfileDependency<T>(reply: FastifyReply, operation: () => Promise<T>): Promise<T | FastifyReply> {
  try {
    return await operation();
  } catch (error) {
    if (error instanceof ActiveAgentProfileAccessError) return reply.code(503).send({ error: error.message });
    if (error instanceof PiWebPluginManifestRuntimeError) {
      return reply.code(error.statusCode).send({
        error: `Required Terminal plugin runtime is ${error.runtimeStatus}`,
        code: `required-plugin-runtime-${error.runtimeStatus}`,
        detail: error.message,
      });
    }
    throw error;
  }
}

export async function buildApp(deps: AppDependencies = {}): Promise<FastifyInstance> {
  const configService = deps.config ?? createFilePiWebConfigService();
  const readConfig = () => readEffectiveConfig(configService);
  const startupConfig = await readConfig();
  const app = createHttpServer("web", startupConfig, deps);
  // Vite proxies development API requests here, while production and machine-scoped
  // API requests already terminate here, so this is the shared browser HTTP edge.
  await app.register(fastifyCompress, {
    globalCompression: true,
    globalDecompression: false,
    threshold: 1024,
  });
  await app.register(fastifyWebsocket);
  installPluginBackendChannelWebSocketPayloadLimit(app.websocketServer);

  const projects = deps.projects ?? new ProjectService(new ProjectStore());
  const activeHostAccess = startupConfig.hostAccess === undefined ? null : requireHostAccess(startupConfig.hostAccess);
  registerBrowserRequestGuard(app, activeHostAccess ?? undefined);
  if (activeHostAccess === null) {
    app.log.warn("Host access is undecided; the hostname allowlist is off. Choose a policy in Settings → General or set hostAccess in the gateway config. Origin checks remain active.");
  }
  const readInstallationName = async () => installationDisplayName((await readConfig()).installationName);
  const sessionDaemon = deps.sessionDaemon ?? new SessionDaemonClient();
  const daemonWorkspaces = new SessionDaemonWorkspaceCatalog(sessionDaemon);
  const workspaces = deps.workspaceCatalog ?? daemonWorkspaces;
  const agentProfileProvider = deps.agentProfileProvider ?? new SessionDaemonActiveAgentProfileProvider(sessionDaemon);
  const devPluginPairing = process.env["PI_WEB_DEV_PLUGIN_PAIRING"];
  const piWebPlugins = deps.piWebPlugins ?? new PiWebPluginService({
    relaxBrowserPairing: devPluginPairing === undefined ? false : parsePiWebEnvBoolean(devPluginPairing, "PI_WEB_DEV_PLUGIN_PAIRING"),
    configProvider: readConfig,
    agentDirProvider: () => desiredPluginAgentDir(agentProfileProvider, configService),
    runtimeProvider: daemonWorkspaces,
    recoveryProvider: () => loadServerPluginRecoveryConfig(),
  });
  const piPackages = deps.piPackages ?? createActiveProfilePiPackageService(agentProfileProvider);
  const piWebStatusCache = deps.piWebStatusCache ?? createPiWebStatusCache(
    async ({ force }) => {
      const activeAgentProfile = await agentProfileProvider.getActiveAgentProfile();
      return getPiWebStatus(sessionDaemon, {
        forceReleaseCheck: force,
        ...(activeAgentProfile.status === "available" ? { activeAgentProfile: activeAgentProfile.profile } : {}),
      });
    },
    { onError: (error) => { app.log.warn({ err: error }, "failed to refresh PI WEB status cache"); } },
  );
  const machines = deps.machines ?? new MachineService(undefined, {
    localName: readInstallationName,
    onNameDiscoveryError: (machineId, error) => { app.log.warn({ machineId, err: error }, "Remote installation name discovery failed; using cached or default name"); },
    localRuntime: () => getPiWebRuntime(sessionDaemon),
  });

  // Static gateway themes follow desired configuration, not sessiond's immutable
  // runtime profile. This endpoint must remain available before runtime startup.
  const themeCatalog = deps.themeCatalog ?? new PiWebThemeCatalog(new PiWebPluginCatalog({
    configProvider: readConfig,
    agentDirProvider: async () => effectiveAgentConfig(process.env, await readConfig()).dir,
  }));
  registerThemeCatalogRoutes(app, themeCatalog, configService);
  await registerInstalledClientAssetRoutes(app);

  app.get("/pi-web-plugins/manifest.json", async (_request, reply) => withProfileDependency(reply, () => piWebPlugins.manifest()));

  app.get<{ Params: { pluginId: string; "*": string } }>("/pi-web-plugins/:pluginId/*", async (request, reply) => {
    const assetPath = request.params["*"];
    if (await proxyMachinePluginAsset(machines, request.params.pluginId, assetPath, request.url, reply)) return;

    // Keep serving old query-revision URLs, but a revision in the path is authoritative.
    const revisionPath = /^revisions\/(sha256:[a-f0-9]{64})\/(.+)$/u.exec(assetPath);
    return withProfileDependency(reply, async () => {
      const asset = await piWebPlugins.readAsset(
        request.params.pluginId,
        revisionPath?.[2] ?? assetPath,
        revisionPath?.[1] ?? new URL(request.url, "http://pi-web.local").searchParams.get("v") ?? undefined,
      );
      if (asset === undefined) return reply.code(404).send({ error: "Plugin asset not found" });
      return reply.type(asset.contentType).send(asset.content);
    });
  });

  app.get<{ Querystring: { refresh?: string } }>("/api/pi-web/status", async (request) => request.query.refresh === "1"
    ? piWebStatusCache.refresh({ force: true })
    : piWebStatusCache.get());
  app.get("/api/pi-web/version", async () => {
    const activeAgentProfile = await agentProfileProvider.getActiveAgentProfile();
    return getPiWebVersionStatus(sessionDaemon, activeAgentProfile.status === "available" ? { activeAgentProfile: activeAgentProfile.profile } : {});
  });
  // Web readiness must not wait for sessiond: dev Compose starts the daemon
  // only after the web-owned initial build and API startup have completed.
  app.get("/api/pi-web/health", () => Promise.resolve({ ok: true, serviceInstance: process.env["PI_WEB_WINDOWS_SERVICE_INSTANCE"] }));
  app.get("/api/pi-web/runtime", async () => getPiWebRuntime(sessionDaemon));
  app.get("/api/pi-web/identity", async () => ({ name: await readInstallationName() }));
  app.get("/api/plugins", async (_request, reply) => withProfileDependency(reply, () => piWebPlugins.plugins()));
  app.get("/api/machines/local/plugins", async (_request, reply) => withProfileDependency(reply, () => piWebPlugins.plugins()));
  registerPiPackageRoutes(app, piPackages);
  registerPiPackageRoutes(app, piPackages, "/api/machines/local");
  const invalidatingConfigService = invalidatePiWebStatusOnWrite(configService, piWebStatusCache);
  registerConfigRoutes(app, invalidatingConfigService, activeHostAccess);
  registerLocalMachineConfigRoutes(app, invalidatingConfigService);

  const navigationPreferences = deps.navigationPreferences ?? new NavigationPreferenceStore();
  registerNavigationPreferenceRoutes(app, navigationPreferences);
  registerNavigationPreferenceRoutes(app, navigationPreferences, "/api/machines/local");

  registerMachineRoutes(app, machines);
  registerMachinePluginProxyRoutes(app, machines);

  registerLocalProjectRoutes(app, projects, workspaces, "/api", configService);
  registerLocalProjectRoutes(app, projects, workspaces, "/api/machines/local", configService);

  registerSessionProxyRoutes(app, sessionDaemon, "/api");
  registerSessionProxyRoutes(app, sessionDaemon, "/api/machines/local");
  registerPairedPluginBackendProxyRoutes(app, sessionDaemon);
  registerPluginBackendResourceProxyRoutes(app, sessionDaemon);
  registerPluginBackendResourceProxyRoutes(app, sessionDaemon, "/api/machines/local");
  registerPluginBackendChannelProxyRoutes(app, sessionDaemon);
  registerWorkspaceExplorerRoutes(app, projects, workspaces, "/api", { config: configService });
  registerWorkspaceExplorerRoutes(app, projects, workspaces, "/api/machines/local", { config: configService });
  const projectTrustDeps = {
    agentDir: async () => (await requireActiveAgentProfile(agentProfileProvider)).dir,
  };
  registerProjectTrustRoutes(app, projects, workspaces, projectTrustDeps);
  registerProjectTrustRoutes(app, projects, workspaces, projectTrustDeps, "/api/machines/local");
  registerWorkspaceDeletionRoutes(app, sessionDaemon);
  registerWorkspaceDeletionRoutes(app, sessionDaemon, "/api/machines/local");

  registerMachineProxyRoutes(app, machines);

  const packagedClientDist = join(dirname(fileURLToPath(import.meta.url)), "..", "client");
  const clientDist = deps.clientDist ?? (existsSync(packagedClientDist) ? packagedClientDist : join(process.cwd(), "dist", "client"));
  if (clientDist !== false && existsSync(clientDist)) {
    const deploymentFlavor = deps.deploymentFlavor ?? createDeploymentFlavorResolver(
      async () => {
        const activeAgentProfile = await agentProfileProvider.getActiveAgentProfile();
        return detectPiWebInstallation(activeAgentProfile.status === "available" ? activeAgentProfile.profile.dir : undefined);
      },
      (error) => { app.log.warn({ err: error }, "failed to detect PI WEB deployment flavor"); },
    );
    const renderHtml = async (_request: unknown, reply: FastifyReply) => {
      const html = await readFile(join(clientDist, "index.html"), "utf8");
      const bootstrap = html.includes("pi-web-theme-data")
        ? await createThemeBootstrap((preference) => readThemeSelection(themeCatalog, configService, preference), themeCatalog) : undefined;
      return reply.header("Cache-Control", "private, no-cache").type("text/html; charset=utf-8")
        .send(deploymentHtmlForFlavor(injectThemeBootstrap(html, bootstrap), await deploymentFlavor()));
    };
    app.get("/", renderHtml);
    app.get("/index.html", renderHtml);
    const hashedAssetsDir = join(clientDist, "assets") + sep;
    await app.register(fastifyStatic, {
      root: clientDist,
      // Vite content-hashes every file under assets/, so a URL never changes
      // meaning; let browsers skip revalidation on reload. Everything else,
      // notably index.html, keeps the default revalidating policy.
      setHeaders: (res, filePath) => {
        if (filePath.startsWith(hashedAssetsDir)) res.header("cache-control", "public, max-age=31536000, immutable");
      },
    });
    registerDeploymentIdentityAssetRoutes(app, { clientDist, flavor: deploymentFlavor, installationName: readInstallationName });
    app.setNotFoundHandler(renderHtml);
  }

  return app;
}
