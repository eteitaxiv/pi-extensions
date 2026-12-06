import type { ExtensionAPI } from "@earendil-works/pi-coding-agent";
import { Type } from "typebox";
import { configPath, normalizeLocation, readConfig, writeConfig } from "./src/config.ts";
import { runDate, runInxiWeather } from "./src/exec.ts";

const text = (value: string, isError = false) => ({ content: [{ type: "text" as const, text: value }], details: {}, ...(isError ? { isError: true } : {}) });

export default function timeAndWeatherExtension(pi: ExtensionAPI): void {
  pi.registerTool({
    name: "learn_day_and_time",
    label: "Learn Day & Time",
    description: "Learn the current day of the week, date, and local time by running `date`. Call whenever the user references today, yesterday, this morning, a meeting time, or elapsed time; volatile clock text is deliberately kept out of the cached system prompt.",
    parameters: Type.Object({}),
    async execute() { return text(await runDate()); },
  });

  pi.registerTool({
    name: "learn_weather",
    label: "Learn Weather",
    description: "Learn current weather for a city through `inxi` and OpenWeatherMap: temperature, conditions, wind, cloud cover, rain, humidity, and pressure. Pass location as City,CountryCode (for example Berlin,DE); if omitted, the configured default location is used.",
    parameters: Type.Object({
      location: Type.Optional(Type.String({ description: "City name and two-letter ISO country code, for example 'Tokyo,JP'. Uses the configured default when omitted." })),
    }),
    async execute(_id, params) {
      try {
        const configured = params.location?.trim() || readConfig().defaultLocation;
        if (!configured) return text("No location supplied and no default is configured. Pass location as 'City,CountryCode' or run /time-and-weather location City,CC.", true);
        return text(await runInxiWeather(normalizeLocation(configured)));
      } catch (error) {
        return text(error instanceof Error ? error.message : String(error), true);
      }
    },
  });

  pi.registerCommand("time-and-weather", {
    description: "Show or set the default weather location: /time-and-weather [status|location City,CC|location clear]",
    handler: async (args, ctx) => {
      const input = args.trim();
      let message: string;
      try {
        if (!input || input === "status") {
          message = `Default weather location: ${readConfig().defaultLocation ?? "not set"}\nConfiguration: ${configPath()}`;
        } else if (input === "location clear") {
          writeConfig({});
          message = "Default weather location cleared.";
        } else if (input.startsWith("location ")) {
          const location = normalizeLocation(input.slice("location ".length));
          writeConfig({ defaultLocation: location });
          message = `Default weather location set to ${location}.`;
        } else {
          message = "Usage: /time-and-weather [status|location City,CC|location clear]";
        }
      } catch (error) {
        message = error instanceof Error ? error.message : String(error);
      }
      if (ctx.hasUI) ctx.ui.notify(message, "info");
      else process.stdout.write(`${message}\n`);
    },
  });
}
