const express = require("express");
const axios = require("axios");
const cors = require("cors");
require("dotenv").config();

const app = express();
const PORT = process.env.PORT || 5000;

const WEATHER_API = "https://api.openweathermap.org/data/2.5/weather";
const GEO_API = "https://api.openweathermap.org/geo/1.0/direct";

app.use(cors());

// ---------- helpers ----------
const normalize = (s = "") =>
  s
    .toLowerCase()
    .normalize("NFD").replace(/[\u0300-\u036f]/g, "") // strip accents
    .replace(/[^a-z0-9]/g, ""); // strip spaces/punct

async function resolveCountry(input) {
  const q = input.trim();
  let fallback = false;

  // Try ISO code (US, USA, IN, etc.)
  if (/^[a-z]{2,3}$/i.test(q)) {
    try {
      const { data } = await axios.get(
        `https://restcountries.com/v3.1/alpha/${encodeURIComponent(q)}`
      );
      return { country: data[0], fallback };
    } catch (_) {}
  }

  // Exact match (fullText)
  try {
    const { data } = await axios.get(
      `https://restcountries.com/v3.1/name/${encodeURIComponent(q)}?fullText=true`
    );
    return { country: data[0], fallback };
  } catch (_) {}

  // Fuzzy search, then choose best match
  const { data } = await axios.get(
    `https://restcountries.com/v3.1/name/${encodeURIComponent(q)}`
  );
  const target = normalize(q);

  let best = data.find(
    (c) =>
      normalize(c.name.common) === target ||
      normalize(c.name.official) === target
  );

  if (!best) {
    // prefer independent sovereign states, then by largest population
    const sovereigns = data.filter((c) => c.independent === true);
    const pool = sovereigns.length ? sovereigns : data;
    best = pool.sort((a, b) => (b.population || 0) - (a.population || 0))[0];
    fallback = true;
  }
  return { country: best, fallback };
}

function toLocalTimeFromOffsetSeconds(offsetSeconds) {
  try {
    const utcNow = Date.now() + new Date().getTimezoneOffset() * 60000;
    return new Date(utcNow + offsetSeconds * 1000).toLocaleString();
  } catch {
    return undefined;
  }
}

async function getWeatherByCoords(lat, lon, apiKey, displayName) {
  const { data } = await axios.get(WEATHER_API, {
    params: { lat, lon, appid: apiKey, units: "metric" },
  });

  return {
    city: displayName || data.name,
    country: data.sys.country,
    temperature: data.main.temp,
    feels_like: data.main.feels_like,
    description: data.weather?.[0]?.description,
    humidity: data.main.humidity,
    pressure: data.main.pressure,
    visibility: (data.visibility / 1000).toFixed(1) + " km",
    wind_speed: data.wind.speed + " m/s",
    sunrise: new Date(data.sys.sunrise * 1000).toLocaleTimeString(),
    sunset: new Date(data.sys.sunset * 1000).toLocaleTimeString(),
    local_time: typeof data.timezone === "number"
      ? toLocalTimeFromOffsetSeconds(data.timezone)
      : undefined,
  };
}

async function getWeatherForCityInCountry(city, countryCode, apiKey) {
  try {
    const geo = await axios.get(GEO_API, {
      params: { q: `${city},${countryCode}`, limit: 1, appid: apiKey },
    });
    if (!geo.data || geo.data.length === 0)
      return { error: `Weather not found for ${city}` };

    const { lat, lon, name } = geo.data[0];
    return await getWeatherByCoords(lat, lon, apiKey, name);
  } catch {
    return { error: `Weather not found for ${city}` };
  }
}

// ---------- route ----------
app.get("/countryweather/:country/:city?", async (req, res) => {
  const { country: countryInput, city } = req.params;
  const apiKey = process.env.WEATHER_API_KEY;

  try {
    const { country: countryData, fallback } = await resolveCountry(countryInput);

    const countryName = countryData?.name?.common;
    const countryCode = countryData?.cca2;
    const capital = Array.isArray(countryData?.capital) ? countryData.capital[0] : null;

    // Capital weather (use coordinates when available -> accurate)
    let capitalWeather = null;
    if (capital) {
      if (countryData.capitalInfo?.latlng?.length === 2) {
        const [lat, lon] = countryData.capitalInfo.latlng;
        capitalWeather = await getWeatherByCoords(lat, lon, apiKey, capital);
      } else {
        capitalWeather = await getWeatherForCityInCountry(capital, countryCode, apiKey);
      }
    }

    // Optional city weather, within this country
    let cityWeather = null;
    if (city) {
      cityWeather = await getWeatherForCityInCountry(city, countryCode, apiKey);
    }

    const currentTime = new Date().toLocaleString();

    res.json({
      country: countryName,
      country_code: countryCode,
      region: countryData.region,
      subregion: countryData.subregion,
      population: countryData.population,
      flag: countryData.flags?.png || countryData.flags?.svg,
      capital,
      capital_weather: capitalWeather,
      city_weather: cityWeather || "No extra city requested",
      current_time: currentTime,
      _fallback: !!fallback, // lets the frontend show a small notice if needed
    });
  } catch (error) {
    res.status(404).json({ error: "Country not found or API error" });
  }
});

// ---------- start ----------
app.listen(PORT, () => {
  console.log(`✅ Server running on http://localhost:${PORT}`);
});
