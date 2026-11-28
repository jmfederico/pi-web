import { message } from "../localization/service";

export default {
  title: message("Rename session", "Session rename dialog title and accessible name"),
  closeRename: message("Close rename session", "Close the session rename dialog"),
  nameLabel: message("Session name", "Session rename input label"),
  nameHelp: message("Shown in the session list instead of the first message.", "Session rename guidance"),
  cancel: message("Cancel", "Session rename dialog cancel action"),
  rename: message("Rename", "Session rename dialog submit action"),
  renaming: message("Renaming…", "Session rename in progress"),
  renameFailed: message<{ error: string }>("Could not rename the session: {error}", "Session rename failure; error is a server diagnostic"),
};
