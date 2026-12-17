import { message } from "../../localization/service";

export default {
  enforced: message<{ variable: string }>("Controlled by {variable}", "Environment-enforced setting; variable is an environment variable name"),
  source: message<{ source: string }>("Source: {source}", "Fallback for an unrecognized setting source reported by the machine"),
  savedInConfig: message("Saved in the config file", "This setting has a saved machine or server override"),
  inherited: message("Inherited from deployment defaults", "A deployment config supplies this setting's value"),
  reset: message("Reset saved override", "Remove a writable config setting to inherit defaults"),
  resetSetting: message<{ setting: string }>("Reset saved override for {setting}", "Accessible reset action; setting is a JSON pointer"),
};
