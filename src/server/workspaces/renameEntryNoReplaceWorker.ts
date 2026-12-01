import { closeSync, constants, openSync } from "node:fs";
import { join, toNamespacedPath } from "node:path";
import { getSystemErrorName } from "node:util";
import { parentPort, workerData } from "node:worker_threads";
import type koffiApi from "koffi";
import type { RenameEntryReply, RenameEntryRequest } from "./renameEntryNoReplace.js";

async function run(request: RenameEntryRequest): Promise<void> {
  const platform = process.platform;
  if (platform !== "linux" && platform !== "darwin" && platform !== "win32") {
    throw new Error("This host does not support moving directories without replacement");
  }
  let koffi: typeof koffiApi;
  try {
    ({ default: koffi } = await import("koffi"));
  } catch (cause) {
    throw new Error("This host does not support moving directories without replacement", { cause });
  }
  if (platform === "win32") renameWindows(koffi, request);
  else renameUnix(koffi, request, platform);
}

function renameUnix(koffi: typeof koffiApi, request: RenameEntryRequest, platform: "linux" | "darwin"): void {
  const libc = koffi.load(null);
  const openat: (fd: number, name: string, flags: number) => number = libc.func("int openat(int, str, int)");
  const close: (fd: number) => number = libc.func("int close(int)");
  const rename: (fromFd: number, from: string, toFd: number, to: string, flags: number) => number = platform === "linux"
    ? libc.func("int renameat2(int, str, int, str, uint)")
    : libc.func("int renameatx_np(int, str, int, str, uint)");
  const noReplace = platform === "linux" ? 1 /* RENAME_NOREPLACE */ : 4 /* RENAME_EXCL */;
  const openDirectory = constants.O_RDONLY | constants.O_DIRECTORY | constants.O_NOFOLLOW;
  const closeOnExec = platform === "linux" ? 0x80000 : 0x1000000; // O_CLOEXEC
  const root = openSync(request.root, openDirectory);
  const opened: number[] = [];
  try {
    // Walk the canonical components relative to open directories. Refuse links
    // inserted after the service's containment check, not just at the leaf parent.
    const pinParent = (parts: string[]): number => {
      let fd = root;
      for (const component of parts) {
        fd = openat(fd, component, openDirectory | closeOnExec);
        if (fd < 0) throw unixError(koffi, "Could not open directory move parent");
        opened.push(fd);
      }
      return fd;
    };
    const from = pinParent(request.source.parent);
    const to = pinParent(request.destination.parent);
    if (rename(from, request.source.name, to, request.destination.name, noReplace) !== 0) {
      throw unixError(koffi, "Could not move directory");
    }
  } finally {
    for (const fd of opened.reverse()) close(fd);
    closeSync(root);
  }
}

function renameWindows(koffi: typeof koffiApi, request: RenameEntryRequest): void {
  type Handle = number | bigint;
  const kernel = koffi.load("kernel32.dll");
  const open: (path: string, access: number, share: number, flags: number) => Handle = (() => {
    const createFile: (path: string, access: number, share: number, security: null, disposition: number, flags: number, template: null) => Handle =
      kernel.func("intptr_t __stdcall CreateFileW(str16, uint32_t, uint32_t, void *, uint32_t, uint32_t, void *)");
    return (path, access, share, flags) => createFile(path, access, share, null, 3 /* OPEN_EXISTING */, flags, null);
  })();
  const close: (handle: Handle) => number = kernel.func("int __stdcall CloseHandle(intptr_t)");
  const info: (handle: Handle, kind: number, data: Uint32Array, size: number) => number =
    kernel.func("int __stdcall GetFileInformationByHandleEx(intptr_t, int, void *, uint32_t)");
  const moveFile: (source: string, destination: string, flags: number) => number = kernel.func("int __stdcall MoveFileExW(str16, str16, uint32_t)");
  const getLastError: () => number = kernel.func("uint32_t __stdcall GetLastError()");
  const opened: Handle[] = [];
  const pinned = new Set<string>();
  const pin = (path: string): void => {
    if (pinned.has(path)) return;
    // Do not share writes or deletion: a pinned directory cannot be replaced
    // or made into a reparse point before MoveFileExW consumes the paths.
    const handle = open(toNamespacedPath(path), 0x80 /* FILE_READ_ATTRIBUTES */, 1 /* FILE_SHARE_READ */,
      0x02200000 /* FILE_FLAG_BACKUP_SEMANTICS | FILE_FLAG_OPEN_REPARSE_POINT */);
    if (handle === -1 || handle === -1n) throw windowsError(getLastError(), "Could not open directory move parent");
    opened.push(handle);
    const attributes = new Uint32Array(2); // FILE_ATTRIBUTE_TAG_INFO
    if (info(handle, 9 /* FileAttributeTagInfo */, attributes, attributes.byteLength) === 0) {
      throw windowsError(getLastError(), "Could not inspect directory move parent");
    }
    const flags = attributes[0] ?? 0;
    if ((flags & 0x10 /* FILE_ATTRIBUTE_DIRECTORY */) === 0 || (flags & 0x400 /* FILE_ATTRIBUTE_REPARSE_POINT */) !== 0) {
      throw new Error("Directory move parent is not an ordinary directory");
    }
    pinned.add(path);
  };
  try {
    pin(request.root);
    const pinParent = (parts: string[]): string => {
      let path = request.root;
      for (const component of parts) {
        path = join(path, component);
        pin(path);
      }
      return path;
    };
    const source = join(pinParent(request.source.parent), request.source.name);
    const destination = join(pinParent(request.destination.parent), request.destination.name);
    // No MOVEFILE_REPLACE_EXISTING or MOVEFILE_COPY_ALLOWED flags.
    if (moveFile(toNamespacedPath(source), toNamespacedPath(destination), 0) === 0) {
      throw windowsError(getLastError(), "Could not move directory");
    }
  } finally {
    for (const handle of opened.reverse()) close(handle);
  }
}

function unixError(koffi: typeof koffiApi, message: string): Error {
  const code = getSystemErrorName(-koffi.errno());
  return Object.assign(new Error(`${message} (${code})`), { code });
}

function windowsError(error: number, message: string): Error {
  const code = error === 80 || error === 183 ? "EEXIST" : error === 17 ? "EXDEV" : undefined;
  return Object.assign(new Error(`${message} (Windows error ${String(error)})`), { code });
}

if (parentPort === null) throw new Error("Directory move worker requires a parent port");
const port = parentPort;
// oxlint-disable-next-line typescript/consistent-type-assertions -- The host sends this request when creating the worker.
const request = workerData as RenameEntryRequest;
await run(request).then(
  () => { port.postMessage({ ok: true } satisfies RenameEntryReply); },
  (error: unknown) => {
    const code = error instanceof Error && "code" in error && typeof error.code === "string" ? error.code : undefined;
    port.postMessage({ ok: false, message: error instanceof Error ? error.message : String(error), ...(code === undefined ? {} : { code }) } satisfies RenameEntryReply);
  },
);
