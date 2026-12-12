// Local unit conversion (discardapi backend is down).
// Linear units are expressed as factors to a base unit per dimension;
// temperature is handled separately because it has an offset.
const LINEAR = {
  // length (base: metre)
  mm: ['length', 0.001], cm: ['length', 0.01], m: ['length', 1], km: ['length', 1000],
  in: ['length', 0.0254], inch: ['length', 0.0254], ft: ['length', 0.3048], feet: ['length', 0.3048],
  yd: ['length', 0.9144], mi: ['length', 1609.344], mile: ['length', 1609.344], miles: ['length', 1609.344],
  // mass (base: gram)
  mg: ['mass', 0.001], g: ['mass', 1], kg: ['mass', 1000], t: ['mass', 1000000], tonne: ['mass', 1000000],
  oz: ['mass', 28.349523125], lb: ['mass', 453.59237], lbs: ['mass', 453.59237],
  // volume (base: litre)
  ml: ['volume', 0.001], l: ['volume', 1], litre: ['volume', 1], liter: ['volume', 1],
  gal: ['volume', 3.785411784], gallon: ['volume', 3.785411784],
  // time (base: second)
  s: ['time', 1], sec: ['time', 1], min: ['time', 60], h: ['time', 3600], hr: ['time', 3600],
  hour: ['time', 3600], hours: ['time', 3600], day: ['time', 86400], days: ['time', 86400],
  week: ['time', 604800], weeks: ['time', 604800],
  // data (base: byte, decimal)
  b: ['data', 1], kb: ['data', 1000], mb: ['data', 1000 ** 2], gb: ['data', 1000 ** 3], tb: ['data', 1000 ** 4],
  // speed (base: m/s)
  'm/s': ['speed', 1], 'km/h': ['speed', 1000 / 3600], kmh: ['speed', 1000 / 3600], mph: ['speed', 1609.344 / 3600],
  // area (base: m2)
  'm2': ['area', 1], 'km2': ['area', 1000000], ha: ['area', 10000], acre: ['area', 4046.8564224], acres: ['area', 4046.8564224],
};
const TEMPERATURE = new Set(['c', 'f', 'k', 'celsius', 'fahrenheit', 'kelvin']);

function convertTemperature(value, from, to) {
  const norm = (u) => (u.startsWith('c') ? 'c' : u.startsWith('f') ? 'f' : 'k');
  const f = norm(from);
  const t = norm(to);
  const celsius = f === 'c' ? value : f === 'f' ? (value - 32) * 5 / 9 : value - 273.15;
  return t === 'c' ? celsius : t === 'f' ? celsius * 9 / 5 + 32 : celsius + 273.15;
}

function formatNumber(n) {
  if (!Number.isFinite(n)) return String(n);
  const rounded = Math.abs(n) >= 0.0001 || n === 0 ? Number(n.toFixed(6)) : Number(n.toPrecision(4));
  return String(rounded);
}

module.exports = {
  command: 'convert',
  aliases: ['unit', 'unitconvert'],
  category: 'tools',
  description: 'Convert units (e.g., c → f, m → km, kg → g)',
  usage: '.convert <from_unit> <to_unit> <value>',

  async handler(sock, message, args, context = {}) {
    const chatId = context.chatId || message.key.remoteJid;

    if (!args || args.length < 3) {
      return await sock.sendMessage(chatId, { text: '*Usage:* .convert <from_unit> <to_unit> <value>\nExample: .convert c f 20' }, { quoted: message });
    }

    const fromUnit = args[0].toLowerCase();
    const toUnit = args[1].toLowerCase();
    const value = Number(args[2]);

    if (Number.isNaN(value)) {
      return await sock.sendMessage(chatId, { text: '❌ Value must be a number.' }, { quoted: message });
    }

    let result = null;
    if (TEMPERATURE.has(fromUnit) && TEMPERATURE.has(toUnit)) {
      result = convertTemperature(value, fromUnit, toUnit);
    } else if (LINEAR[fromUnit] && LINEAR[toUnit] && LINEAR[fromUnit][0] === LINEAR[toUnit][0]) {
      result = value * LINEAR[fromUnit][1] / LINEAR[toUnit][1];
    }

    if (result === null) {
      return await sock.sendMessage(chatId, {
        text: `❌ Cannot convert *${fromUnit}* to *${toUnit}*.\nSupported: temperature (c/f/k), length (mm/cm/m/km/in/ft/mi), mass (g/kg/lb/oz), volume (ml/l/gal), time (s/min/h/day), data (kb/mb/gb), speed (km/h, mph), area (m2/km2/ha/acre).`
      }, { quoted: message });
    }

    const reply =
      `⚡ *Unit Conversion*\n\n` +
      `🔹 From: ${formatNumber(value)} ${fromUnit}\n` +
      `🔹 To: ${toUnit}\n` +
      `✅ Result: ${formatNumber(result)} ${toUnit}`;

    await sock.sendMessage(chatId, { text: reply }, { quoted: message });
  }
};
