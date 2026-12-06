import { execFile } from "node:child_process";

const DATE_TIMEOUT_MS = 5_000;
const WEATHER_TIMEOUT_MS = 30_000;

function run(command: string, args: string[], timeout: number): Promise<string> {
  return new Promise((resolve, reject) => {
    execFile(command, args, { timeout }, (error, stdout, stderr) => {
      if (error) reject(new Error(`Failed to run ${command}: ${error.message}${stderr ? `\n${stderr.trim()}` : ""}`));
      else resolve(stdout.trim());
    });
  });
}

export function runDate(): Promise<string> {
  return run("date", [], DATE_TIMEOUT_MS);
}

/** inxi >=9 takes the location as an argument of -w; -c 0 disables raw color bytes. */
export function runInxiWeather(location: string): Promise<string> {
  return run("inxi", ["-xxxw", location, "-c", "0"], WEATHER_TIMEOUT_MS);
}
