# pi-ete-time-and-weather

On-demand local date/time and worldwide weather tools for [Pi](https://pi.dev). The package exists to keep volatile clock text out of the system prompt: tool results live at the conversation tail, where a changing time does not invalidate the provider's cached prompt prefix.

## Requirements

- A Unix-like environment with the `date` command
- `inxi` 9.x or newer for weather; its weather data comes from OpenWeatherMap
- Network access to OpenWeatherMap for weather calls

## Install

```bash
pi install npm:pi-ete-time-and-weather
```

Reload or restart long-lived Pi hosts after installation. Remove with `pi remove npm:pi-ete-time-and-weather`.

## Tools

`learn_day_and_time` runs `date` and returns the local day, date, time, and zone reported by the host. The model is instructed to call it whenever relative dates or elapsed time matter.

`learn_weather` runs `inxi -xxxw <City,CC> -c 0` and returns temperature, conditions, wind, cloud cover, rain, humidity, and pressure. Its `location` parameter is optional when a default has been configured:

```text
/time-and-weather status
/time-and-weather location Berlin,DE
/time-and-weather location clear
```

Locations use a city name and two-letter country code, such as `Tokyo,JP` or `New York,US`. Validation happens before `inxi` runs, and `execFile` invokes both programs directly without a shell. The `-c 0` argument disables inxi's raw color-control bytes; inxi 9.x takes the location as an argument of `-w`, not through the removed `-W` option.

Configuration is stored with mode `0600` at `~/.pi/agent/time-and-weather.json`, or beside `settings.json` in a custom agent directory. Set `PI_TIME_AND_WEATHER_CONFIG` to override the path.

## Privacy and limitations

The requested city is sent by inxi to OpenWeatherMap. Date/time calls are local. Weather accuracy, rate limits, and availability belong to inxi and OpenWeatherMap; this package does not require or store an API key itself. Windows is not supported by the current `date`/`inxi` backend.

## Tests

```bash
npm test
```

Tests cover location validation, isolated configuration, real local date execution, and weather argument construction through a synthetic `inxi` executable. They make no weather network request.

## License

MIT
