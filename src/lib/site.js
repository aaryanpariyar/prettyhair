import salon from '../data/salon.json';
import ui from '../data/ui.json';

export { salon, ui };

const PERIOD = (h) => (h < 12 ? 'बिहान' : h < 16 ? 'दिउँसो' : 'साँझ');

function time(hhmm, lang) {
  const [h, m] = hhmm.split(':').map(Number);
  const h12 = h % 12 || 12;
  if (lang === 'en') return `${h12}:${String(m).padStart(2, '0')} ${h < 12 ? 'AM' : 'PM'}`;
  const n = (x) => x.toLocaleString('ne-NP', { minimumIntegerDigits: x === m ? 2 : 1 });
  return `${PERIOD(h)} ${n(h12)}${m ? `:${n(m)}` : ''} बजे`;
}

const hours = (lang) => {
  const [a, b] = [salon.hours.opens, salon.hours.closes].map((x) => time(x, lang));
  return lang === 'en' ? `${a} to ${b}` : `${a}देखि ${b}सम्म`;
};

/** Text for one language, with {hours} filled in. Missing text stays null, so pages can mark it TODO. */
export const translator = (lang) => (v) => v?.[lang]?.replace('{hours}', hours(lang)) ?? null;

export const number = (n, lang) => n.toLocaleString(lang === 'ne' ? 'ne-NP' : 'en-IN');
export const hoursText = hours;

export const links = (lang) => {
  const whatsapp = `https://wa.me/${salon.phone.replace(/\D/g, '')}`;
  return {
    whatsapp,
    call: `tel:${salon.phone}`,
    book: salon.bookingUrl || `${whatsapp}?text=${encodeURIComponent(ui.bookMessage[lang])}`,
    directions: `https://www.google.com/maps/dir/?api=1&destination=${salon.map.lat},${salon.map.lng}`,
    embed: `https://www.google.com/maps?q=${salon.map.lat},${salon.map.lng}&z=17&hl=${lang}&output=embed`,
  };
};
