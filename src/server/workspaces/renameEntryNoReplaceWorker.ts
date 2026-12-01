import { closeSync, constants, openSync } from "node:fs";
import { toNamespacedPath } from "node:path";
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
  const ntdll = koffi.load("ntdll.dll");
  const createFile: (path: string, access: number, share: number, security: null, disposition: number, flags: number, template: null) => Handle =
    kernel.func("intptr_t __stdcall CreateFileW(str16, uint32_t, uint32_t, void *, uint32_t, uint32_t, void *)");
  const close: (handle: Handle) => number = kernel.func("int __stdcall CloseHandle(intptr_t)");
  const info: (handle: Handle, kind: number, data: Uint32Array, size: number) => number =
    kernel.func("int __stdcall GetFileInformationByHandleEx(intptr_t, int, void *, uint32_t)");
  const getLastError: () => number = kernel.func("uint32_t __stdcall GetLastError()");
  const toDosError: (status: number) => number = ntdll.func("uint32_t __stdcall RtlNtStatusToDosError(int32_t)");
  const setInformation: (handle: Handle, io: Buffer, data: Buffer, size: number, kind: number) => number =
    ntdll.func("int32_t __stdcall NtSetInformationFile(intptr_t, void *, void *, uint32_t, int)");

  const unicodeString = koffi.struct({ Length: "uint16_t", MaximumLength: "uint16_t", Buffer: "void *" });
  const objectAttributes = koffi.struct({
    Length: "uint32_t", RootDirectory: "intptr_t", ObjectName: "void *", Attributes: "uint32_t",
    SecurityDescriptor: "void *", SecurityQualityOfService: "void *",
  });
  const renameInformation = koffi.struct({ ReplaceIfExists: "uint8_t", RootDirectory: "intptr_t", FileNameLength: "uint32_t", FileName: "uint16_t" });
  const openFile: (out: Handle[], access: number, attributes: Buffer, io: Buffer, share: number, options: number) => number =
    ntdll.func("__stdcall", "NtOpenFile", "int32_t", [koffi.out(koffi.pointer("intptr_t")), "uint32_t", "void *", "void *", "uint32_t", "uint32_t"]);

  const io = Buffer.alloc(2 * koffi.sizeof("intptr_t")); // IO_STATUS_BLOCK
  const opened: Handle[] = [];
  const share = 3; // FILE_SHARE_READ | FILE_SHARE_WRITE, not FILE_SHARE_DELETE
  const parentAccess = 0x1000a0; // SYNCHRONIZE | FILE_READ_ATTRIBUTES | FILE_TRAVERSE
  const openRelative = (parent: Handle, name: string, access: number): Handle => {
    const attrSize = koffi.sizeof(objectAttributes);
    const textOffset = attrSize + koffi.sizeof(unicodeString);
    const textSize = Buffer.byteLength(name, "utf16le");
    // Keep the entire pointer tree alive in one buffer for the synchronous call.
    const attributes = Buffer.alloc(textOffset + textSize);
    attributes.write(name, textOffset, textSize, "utf16le");
    const unicode = attributes.subarray(attrSize, textOffset);
    koffi.encode(unicode, unicodeString, { Length: textSize, MaximumLength: textSize, Buffer: attributes.subarray(textOffset) });
    koffi.encode(attributes, objectAttributes, {
      Length: attrSize, RootDirectory: parent, ObjectName: unicode, Attributes: 0x40 /* OBJ_CASE_INSENSITIVE */,
      SecurityDescriptor: null, SecurityQualityOfService: null,
    });
    const result: Handle[] = [0];
    const status = openFile(result, access, attributes, io, share, 0x00200020 /* FILE_OPEN_REPARSE_POINT | FILE_SYNCHRONOUS_IO_NONALERT */);
    if (status < 0) throw windowsError(toDosError(status), "Could not open directory move entry");
    const handle = result[0];
    if (handle === undefined || handle === 0 || handle === 0n) throw new Error("Directory move entry did not open");
    opened.push(handle);
    return handle;
  };
  const checkDirectory = (handle: Handle): void => {
    const attributes = new Uint32Array(2); // FILE_ATTRIBUTE_TAG_INFO
    if (info(handle, 9 /* FileAttributeTagInfo */, attributes, attributes.byteLength) === 0) {
      throw windowsError(getLastError(), "Could not inspect directory move parent");
    }
    const flags = attributes[0] ?? 0;
    if ((flags & 0x10 /* FILE_ATTRIBUTE_DIRECTORY */) === 0 || (flags & 0x400 /* FILE_ATTRIBUTE_REPARSE_POINT */) !== 0) {
      throw new Error("Directory move parent is not an ordinary directory");
    }
  };
  try {
    const root = createFile(toNamespacedPath(request.root), parentAccess, share, null, 3 /* OPEN_EXISTING */,
      0x02200000 /* FILE_FLAG_BACKUP_SEMANTICS | FILE_FLAG_OPEN_REPARSE_POINT */, null);
    if (root === -1 || root === -1n) throw windowsError(getLastError(), "Could not open workspace root");
    opened.push(root);
    checkDirectory(root);
    const openParent = (parts: string[]): Handle => {
      let parent = root;
      for (const component of parts) {
        parent = openRelative(parent, component, parentAccess);
        checkDirectory(parent);
      }
      return parent;
    };
    // All components after the workspace root are opened relative to held
    // handles. The rename consumes a source handle and a single destination
    // name, so it never reinterprets the checked parents as path strings.
    const from = openParent(request.source.parent);
    const sameParent = request.source.parent.length === request.destination.parent.length
      && request.source.parent.every((part, index) => part === request.destination.parent[index]);
    const to = sameParent ? 0 : openParent(request.destination.parent);
    const source = openRelative(from, request.source.name, 0x110000 /* SYNCHRONIZE | DELETE */);
    const leaf = Buffer.from(request.destination.name, "utf16le");
    const rename = Buffer.alloc(koffi.sizeof(renameInformation) + leaf.byteLength);
    koffi.encode(rename, renameInformation, { ReplaceIfExists: 0, RootDirectory: to, FileNameLength: leaf.byteLength, FileName: 0 });
    leaf.copy(rename, koffi.offsetof(renameInformation, "FileName"));
    const status = setInformation(source, io, rename, rename.byteLength, 10 /* FileRenameInformation */);
    if (status < 0) throw windowsError(toDosError(status), "Could not move directory");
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
