export function business_time_to_utc(value, time_zone) {
  const text = String(value || '');
  if (!/^\d{4}-\d{2}-\d{2}(T\d{2}:\d{2})?$/.test(text)) return null;
  const wall_text = text.length === 10 ? `${text}T00:00` : text;
  const wall = new Date(`${wall_text}:00Z`);
  if (Number.isNaN(wall.getTime()) || wall.toISOString().slice(0, 16) !== wall_text) return null;
  const offset = new Intl.DateTimeFormat('en-US', { timeZone: time_zone, timeZoneName: 'longOffset' })
    .formatToParts(wall).find((part) => part.type === 'timeZoneName').value.replace('GMT', '');
  return new Date(`${wall_text}:00${offset || 'Z'}`);
}

export function utc_to_business_input(date, time_zone) {
  return new Intl.DateTimeFormat('sv-SE', {
    timeZone: time_zone, year: 'numeric', month: '2-digit', day: '2-digit', hour: '2-digit', minute: '2-digit', hourCycle: 'h23',
  }).format(date).replace(' ', 'T');
}
