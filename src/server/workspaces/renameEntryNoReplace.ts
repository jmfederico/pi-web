import { toNamespacedPath } from "node:path";
import { getSystemErrorName } from "node:util";

type RenameEntry = (source: string, destination: string) => void;
let nativeRename: Promise<RenameEntry> | undefined;

// Node's rename can replace an empty destination directory, even if a separate
// existence check just passed. Require the OS to enforce no replacement.
export async function renameEntryNoReplace(source: string, destination: string): Promise<void> {
  const rename = await (nativeRename ??= loadNativeRename());
  rename(source, destination);
}

async function loadNativeRename(): Promise<RenameEntry> {
  const platform = process.platform;
  if (platform !== "linux" && platform !== "darwin" && platform !== "win32") {
    throw new Error("This host does not support moving directories without replacement");
  }
  try {
    const { default: koffi } = await import("koffi");
    if (platform === "win32") {
      const kernel = koffi.load("kernel32.dll");
      const moveFile: (source: string, destination: string, flags: number) => number = kernel.func("int __stdcall MoveFileExW(str16, str16, uint32_t)");
      const getLastError: () => number = kernel.func("uint32_t __stdcall GetLastError()");
      return (source, destination) => {
        // No MOVEFILE_REPLACE_EXISTING or MOVEFILE_COPY_ALLOWED flags.
        if (moveFile(toNamespacedPath(source), toNamespacedPath(destination), 0) !== 0) return;
        const error = getLastError();
        if (error === 80 || error === 183) throw renameError("EEXIST"); // ERROR_FILE_EXISTS / ERROR_ALREADY_EXISTS
        if (error === 17) throw renameError("EXDEV"); // ERROR_NOT_SAME_DEVICE
        throw new Error(`Could not move directory (Windows error ${String(error)})`);
      };
    }

    const libc = koffi.load(null);
    const callRename = platform === "linux"
      ? (() => {
        const renameat2: (sourceFd: number, source: string, destinationFd: number, destination: string, flags: number) => number = libc.func("int renameat2(int, str, int, str, uint)");
        const AT_FDCWD = -100;
        const RENAME_NOREPLACE = 1;
        return (source: string, destination: string): number => renameat2(AT_FDCWD, source, AT_FDCWD, destination, RENAME_NOREPLACE);
      })()
      : (() => {
        const renamex: (source: string, destination: string, flags: number) => number = libc.func("int renamex_np(str, str, uint)");
        const RENAME_EXCL = 4;
        return (source: string, destination: string): number => renamex(source, destination, RENAME_EXCL);
      })();
    return (source, destination) => {
      if (callRename(source, destination) !== 0) throw renameError(getSystemErrorName(-koffi.errno()));
    };
  } catch (cause) {
    throw new Error("This host does not support moving directories without replacement", { cause });
  }
}

function renameError(code: string): NodeJS.ErrnoException {
  return Object.assign(new Error(`Could not move directory (${code})`), { code });
}
