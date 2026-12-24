# Salon website (BookFlow Silver tier)

A fast, two-language salon website: English at `/`, Nepali at `/ne/`. Built with Astro and Tailwind into plain static files.

## Run it

Needs Node 22.23.4 or newer, and Yarn.

```sh
yarn            # install, first time only
yarn dev        # live preview at http://localhost:4321
yarn build      # makes the site in dist/, then lists what is still TODO
yarn preview    # shows the built site
```

## Fill in the details

Everything about the salon is in `src/data/salon.json`. `null` means TODO: the page shows a TODO tag for missing services and photos, and `yarn build` lists every one. Text always needs both `en` and `ne`.

- **Services:** copy an item to add a service. `minutes` and `price` (in rupees) are plain numbers.

  ```json
  { "name": { "en": "...", "ne": "..." }, "description": { "en": "...", "ne": "..." }, "minutes": 30, "price": 1000 }
  ```

- **Photos:** put them in `public/images`, then set `src` to `/images/name.webp` and describe the photo in `alt`. Resize to about 1000 px wide and save as WebP under 250 KB ([squoosh.app](https://squoosh.app) is free). The build warns about larger ones. Delete gallery entries you do not need.
- **Social links:** paste the full link, or use `""` if the salon does not have that account.
- **`bookingUrl`:** the salon's BookFlow link. Until it is set, "Book now" opens WhatsApp.
- **`siteUrl`:** the final address, such as `https://example.com`. Link previews and Google's language links need it. On Railway it can stay `null` while you use the free `up.railway.app` address.
- **`{hours}`** in any text becomes the opening hours.
- **`shareImage`:** the 1200 x 630 picture shown when the link is shared.

## Use it for another salon

Copy this folder without `node_modules`, `dist` and `.git`. Then edit `src/data/salon.json` (including `colors`) and replace the pictures in `public/images`, including `share.png`. Keep `dark` and `mid` dark, and `accent` and `highlight` light, so text stays readable. `src/data/ui.json` holds labels every salon shares.

## Deploy

Clear the TODOs first: the tags are visible to visitors.

**Railway**

1. Push this folder to its own GitHub repository.
2. In Railway, create a project (or open an existing one), add a service from the GitHub repository, and pick it. Railway finds the `Dockerfile` by itself. No database, volume or variables are needed.
3. In the service's Settings, under Networking, generate a domain. Then redeploy once, so the pages pick up that address for link previews and Google.
4. For the salon's own domain, add it in the same place and create the DNS records Railway shows. Set `siteUrl` to it and push.

Every later push to GitHub redeploys the site.
