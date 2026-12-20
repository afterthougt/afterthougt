// 아침 브리핑용 날씨 한 줄 (Open-Meteo, API 키 불필요). 실패하면 null → 줄 자체를 생략한다.
// 실패 사실을 채팅방에 노출하지 않는다(파이프라인 오류를 사용자에게 보여주지 않기).

const WMO = [
  [[0], '맑음', '☀️'],
  [[1], '대체로 맑음', '🌤'],
  [[2], '구름 조금', '⛅'],
  [[3], '흐림', '☁️'],
  [[45, 48], '안개', '🌫'],
  [[51, 53, 55, 56, 57], '이슬비', '🌦'],
  [[61, 63, 65, 66, 67], '비', '🌧'],
  [[71, 73, 75, 77], '눈', '🌨'],
  [[80, 81, 82], '소나기', '🌦'],
  [[85, 86], '눈 소나기', '🌨'],
  [[95, 96, 99], '뇌우', '⛈'],
];

export function describeWeather(code) {
  for (const [codes, label, icon] of WMO) if (codes.includes(code)) return { label, icon };
  return { label: '날씨', icon: '🌡' };
}

export async function fetchWeatherLine(w, fetchImpl = fetch) {
  if (!w?.enabled) return null;
  const url = `https://api.open-meteo.com/v1/forecast?latitude=${w.lat}&longitude=${w.lon}` +
    '&current=temperature_2m,apparent_temperature,weather_code&daily=temperature_2m_max,temperature_2m_min&timezone=Asia%2FSeoul&forecast_days=1';
  try {
    const res = await fetchImpl(url, { signal: AbortSignal.timeout(4000) });
    if (!res.ok) return null;
    const j = await res.json();
    const c = j.current;
    if (typeof c?.temperature_2m !== 'number') return null;
    const { label, icon } = describeWeather(c.weather_code);
    const r = Math.round;
    let line = `${icon} ${w.label} ${label} ${r(c.temperature_2m)}°C (체감 ${r(c.apparent_temperature)}°C)`;
    const max = j.daily?.temperature_2m_max?.[0];
    const min = j.daily?.temperature_2m_min?.[0];
    if (typeof max === 'number' && typeof min === 'number') line += ` · 최저 ${r(min)}° / 최고 ${r(max)}°`;
    return line;
  } catch {
    return null;
  }
}
