import { message } from "../../localization/service";

export default {
  panel: message("Settings panel", "Accessible fallback name when a settings panel has no heading"),
  notices: message("Settings notices", "Accessible name for a settings panel's notice stack"),
  heading: message("Configuration details", "Heading for read-only file and effective settings information"),
  configFile: message("Config file", "Read-only path of the file that stores these settings"),
  createFile: message("Created when you save.", "The config file does not exist yet"),
};
