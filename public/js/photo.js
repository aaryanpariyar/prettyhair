// The photo dialog: product photos (the owner's Shop tab and the admin panel) and the website's photos.
import { $, esc, api, toast, openDialog, closeDialog, busy } from './ui.js';

// Phone photos are several MB: shrink to 900px and re-encode as JPEG before sending.
async function shrink(file) {
  let img;
  try { img = await createImageBitmap(file); } catch { throw new Error('That file is not a photo this browser can open. Try a JPG or PNG.'); }
  const k = Math.min(1, 900 / Math.max(img.width, img.height));
  const c = Object.assign(document.createElement('canvas'), { width: Math.max(1, Math.round(img.width * k)), height: Math.max(1, Math.round(img.height * k)) });
  const g = c.getContext('2d');
  g.fillStyle = '#fff'; g.fillRect(0, 0, c.width, c.height);
  g.drawImage(img, 0, 0, c.width, c.height);
  return c.toDataURL('image/jpeg', 0.82);
}

export const photoUrl = (base, p) => `${base}/products/${p.id}/photo?v=${p.photo}`;

// path: where changes go; src: the photo there now, if any.
export function photoDialog({ name, src, path, onDone }) {
  openDialog(`<form class="stack" id="fPhoto"><h2>${esc(name)} photo</h2>
    <img class="prod-preview" id="photoPreview" alt="" ${src ? `src="${esc(src)}"` : 'hidden'}>
    <label class="field">Choose a photo<input type="file" name="file" accept="image/*" required></label>
    <p class="err" role="alert"></p>
    <div class="row"><button class="btn go">Save photo</button>${src ? '<button type="button" class="btn danger" id="photoDel">Remove</button>' : ''}<button type="button" class="btn ghost" data-close>Cancel</button></div></form>`);
  const f = $('#fPhoto'), input = f.elements.file, err = f.querySelector('.err');
  const send = (btn, make) => { err.textContent = ''; busy(btn, async () => { await api('PUT', path, { photo: await make() }); closeDialog(); toast('Saved.'); await onDone(); }).catch((x) => { err.textContent = x.message; }); };
  input.addEventListener('change', async () => {
    err.textContent = '';
    if (!input.files[0]) return;
    try { $('#photoPreview').src = await shrink(input.files[0]); $('#photoPreview').hidden = false; } catch (x) { err.textContent = x.message; }
  });
  f.addEventListener('submit', (e) => { e.preventDefault(); if (!input.files[0]) { err.textContent = 'Choose a photo first.'; return; } send(f.querySelector('button.go'), () => shrink(input.files[0])); });
  $('#photoDel')?.addEventListener('click', (e) => send(e.target, () => ''));
}
