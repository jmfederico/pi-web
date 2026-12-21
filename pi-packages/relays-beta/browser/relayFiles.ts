import type { FileTreeResponse } from "@jmfederico/pi-web/plugin-api";
import { relayNamePattern } from "./sessionLink.js";

export const relaysRoot = ".pi-web/relays";
const firstFiles = ["status.md", "charter.md", "log.md"];

export function packetNames(listing: FileTreeResponse): string[] {
  return listing.entries.filter((entry) => entry.type === "directory" && relayNamePattern.test(entry.name))
    .map(({ name, modifiedAt }) => ({ name, time: timestamp(modifiedAt) }))
    .sort((a, b) => b.time - a.time || a.name.localeCompare(b.name)).map(({ name }) => name);
}

function timestamp(value: string | undefined): number {
  const time = Date.parse(value ?? "");
  return Number.isNaN(time) ? Number.NEGATIVE_INFINITY : time;
}

export interface RelayFiles {
  paths: readonly string[];
  partial: boolean;
}

/** Discover a bounded set of files without following symlinks or trusting returned paths. */
export async function listRelayFiles(list: (path: string) => Promise<FileTreeResponse>, packet: string): Promise<RelayFiles> {
  const base = `${relaysRoot}/${packet}`;
  const paths: string[] = [];
  const directories = [""];
  let partial = false;
  for (let cursor = 0; cursor < directories.length;) {
    const next = directories.slice(cursor, cursor + 4);
    cursor += next.length;
    const batch = await Promise.all(next.map(async (directory) => {
      try {
        return { directory, listing: await list(directory === "" ? base : `${base}/${directory}`) };
      } catch (error) {
        if (directory === "") throw error;
        return { directory, listing: undefined };
      }
    }));
    for (const { directory, listing } of batch) {
      if (listing === undefined || listing.truncated) partial = true;
      for (const { name, type } of listing?.entries ?? []) {
        if (name === "" || name === "." || name === ".." || name.includes("/") || name.includes("\\")) continue;
        // The session claim is package metadata, not a document.
        if (directory === "" && name === ".session") continue;
        const path = directory === "" ? name : `${directory}/${name}`;
        if (type === "directory") {
          if (directories.length < 40) directories.push(path);
          else partial = true;
        } else if (type === "file") {
          if (paths.length < 250 || firstFiles.includes(path)) paths.push(path);
          else partial = true;
        }
      }
    }
  }
  const priority = (path: string): number => firstFiles.includes(path) ? firstFiles.indexOf(path) : firstFiles.length;
  return { paths: paths.sort((a, b) => priority(a) - priority(b) || a.localeCompare(b)), partial };
}
