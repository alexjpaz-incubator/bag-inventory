# Bag Inventory

Track what is in each physical bag (duffels, bins, totes) with photos and a QR label.
Scan the label with your phone camera and the bag's page opens: where it lives, photos, and what's inside.
Search for an item ("headlamp") to find which bag it is in and where that bag is.

## What's in it

- **Bags and items**: anything you photograph is saved. A **bag** (a tote, a bin, a box) can hold other things; an **item** is anything else, and has its own page, photos, location and label like a bag. The camera tells which it is, and Details on its page lets you switch. Put an item, or a bag, in a bag from its page or from the camera button; the bag's page lists what is in it. A line on a bag's item list can be given its own page with the arrow button beside it: it becomes an item with its own code, keeps its photo, notes and search words, and stays in the bag.
- **Camera button**: opens a live camera with a target. Hold a bag steady and the app opens its entry by itself, or tap to take the picture. A tap with no match creates a new entry with a name and tags. The same camera reads the QR labels.
- **Camera modes**, along the bottom of that camera. It opens in Default, as above. In **Rapid** every tap is another bag: each photo is looked up in the background while the camera stays open. **Multi shot** takes several photos of one bag before looking it up, and adds them all to the bag; "Next bag" starts another. Tap a small photo to remove it.
- **Photos are looked up in the background**: a photo you tap to take shrinks into the lower corner, so you can go on using the app or photograph the next bag. Its toast turns into "Found!" or "New Bag!"; tap it to open the bag. The queue lives in the open page, so closing the app stops it.
- **Blurry photos wait for a look**: a new bag whose photo is all blur, or shows no bag, is held for review instead of joining your bags. The home page says how many are waiting; open one to keep or delete it. Until then it stays out of the gallery, search, lists, checklists and photo matching.
- **Easy to correct**: a match has "Not this bag", and a new entry has "Already have it?".
- **Drawer**, from the button at the top right: bulk add for bags and for items, bulk edit, and starting an activity.
- **Bulk add**: take a few pictures of each bag in turn, or upload a batch. Photos of the same bag are put together.
- **Items with photos**: "Add items" on a bag page photographs what goes inside. Each photo becomes an item, named from what it shows, with extra words to find it by ("flashlight" for a headlamp). Search for either and the item comes up with its photo, its bag and where the bag is.
- **Bulk add items**: on that page the camera stays open and every tap is another item; or choose a batch of photos; or lay several items out and take one photo that lists them all; or type a list, one item on a line ("2 x Tent stakes"). Names can be corrected right there while the rest are still being read.
- **Name**: tap it on the bag page to change it.
- **Location, room, status and contents**: tap to pick any number from lists you edit in the app.
- **Tags**, such as "pink flowers", that you can search by or pick from under **Filter** on the home page.
- **Activities**, such as traveling or moving: tap "Start an activity" in the drawer, name it, choose which of your lists are active, pick the bags you need and get a checklist to tick off. Bags on an active list are on the checklist, also ones you add to the list later; untick a bag to leave it out this time.
- **Lists**: make your own named lists of bags ("Beach bags"). On the home page each has a tab beside "All bags"; swipe sideways or tap a tab to change between them. A bag can be on several, also from its own page.
- **Empty or planned**: a bag with no items and no contents shows as empty by itself. You can note what it will hold ("my pens"). Both show on its card, and search finds them.
- **Archive**: put a bag away without losing anything. It leaves the gallery, search, lists and checklists and waits on the Archive page, where you can restore it. Its label and photos still find it. **Delete** removes a bag, its photos and its log for good.
- **Reminders** to come back to a bag, with an optional note and date. They show on the home page and on checklists; the app sends no phone notifications.
- **Duplicates**: mark a bag that was added twice as a duplicate of the other. Nothing else changes until you tap "Combine them"; "Not a duplicate" takes the mark off.
- **AI Analysis**, in the drawer: one page of suggestions. Tap "Check now" and it looks for bags that were added twice ("Possible duplicates": combine them, or say they are different bags) and photos that are sideways or upside down ("Photos to turn"). Bags held for review are listed there too. It only suggests, and each bag and photo is checked once.
- **Turn a photo**: the round arrow on a photo on the bag page gives it a quarter turn.
- **Gallery** of bags with cover photo, location, item count and code, most recently changed first.
- **Search** across item names, notes and search words, bag names, locations, notes and codes.
- **Bag page**: the newest photo first (it is the bag's cover), then cards: where it is and what kind of things it holds, what is in it, details and the activity log. Location, room, status, contents and lists each show only what is chosen on one line; a tap opens all the choices. On this page the camera button opens a short menu for the bag: **Photo and location** takes its picture and then asks where it is now, set with one tap; **Add or remove items** edits the list in place; the third entry is the usual camera that finds or adds a bag. Less used actions (label, plan, reminder, duplicate, archive, delete) sit together under More.
- **Activity log**: every bag page ends with a dated list of what changed on it, recorded by itself: name, location, room, status, contents, tags, items and photos.
- **QR label** per bag (`/b/<code>/label`), printable, with the 6-character code in text too. Codes skip look-alike characters (no 0/O, 1/I/L).
- **Installable PWA**: manifest, icons, service worker. Recently opened bags, the gallery and their photos stay readable offline. Edits need a connection.
- **Private**: Cloudflare Access asks people to sign in and only lets in the emails you choose.

## Bags, items and what is inside

Everything saved is a row in `bags`. `kind` is `bag` or `item` (migration 0016; everything from before is a bag), and `inside` is the code of the bag it is in. Only a bag can be pointed at, and a bag can't end up inside itself. The lighter `items` rows are a bag's list of contents, each with a quantity and an optional photo; they have no page of their own.

## Groups, colors and bulk edit

A bag has four tap-to-pick groups: location (a house, a trip), room, status (such as "Moving") and contents. Each is a column in `bags` holding "A, B"; the lists to pick from are in `choices`. Free-form tags are in `bag_tags`.

Every badge has a color. New names in a group take the least used color, and tags take one from their own words ("pink flowers" is pink). Changing a color saves it in `colors`. The palette is `COLORS` in `src/worker.js` and `public/tags.js`, and `.c-*` in `styles.css`. `icons.js` picks icons by keyword.

**Bulk edit** collects saved bags with the live camera, from QR labels or from a list, then changes them in one request to `/api/bulk`. Location and room are replaced; status, contents and tags are added or removed. Scanning there never adds a bag. Icons are from [Material Design Icons](https://pictogrammers.com) (Apache 2.0).

## Pattern matching

`src/vision.js` uses two Workers AI models:

- `embeddinggemma-2` turns each saved photo into a fingerprint, stored in `photos.embedding`. A new photo is compared with all of them to shortlist the closest three bags.
- `gemma-4-26b-a4b-it` looks at the new photo next to each shortlisted bag and says whether it is the same one. It also writes the name, tags and description of a new bag, and names items from their photos (`describeItems`). To use another model, change `askVision`.

A new bag is held for review (`bags.review` says why) in two cases. The browser measures how sharp the photo is (`isBlurry` in `public/util.js`, no AI): a photo with nothing in focus is a "Blurry photo". And the vision model says when it sees no bag at all. A photo that matches a saved bag is never held.

AI Analysis (`src/analysis.js`) reuses both: fingerprints shortlist pairs of saved bags and the side-by-side check decides, and `photoTurn` asks the model which way is up. Its page asks for one small step at a time (`POST /api/analysis/step`: one bag compared with the rest, or three photos), so no request runs long. `findings` holds the suggestions and what was already checked; a pair of bags and a photo are never paid for twice. A turned photo is redrawn in the browser and saved under a new key (`PUT /api/photos/<key>/image`).

Different prints can have similar fingerprints, so the shortlist never decides alone. Two bags in the same print may still be confused.

Cost, measured in December 2026 (Workers AI includes 10,000 neurons a day): a fingerprint is 0.04 neurons, a side-by-side check 4 to 7, and a name with tags about 5. A photo is at most about 27. An item photo is one request to the same model and no fingerprint. The live camera sends at most one frame a second for 45 seconds and stops after 6 side-by-side checks that say no (`public/camera.js`).

If Workers AI is down or over the daily allowance, bags and photos still save. Missing fingerprints are filled in after a later lookup.

## Stack

Cloudflare Workers (API + static assets with SPA fallback), D1 (SQLite) for bags/items/photo records, R2 for photo files, Workers AI for matching and names.
Front end is plain HTML/CSS/JS in `public/`, no build step.

```
src/worker.js          API, auth, QR code SVG, photo serving
src/activity.js        activity log: what each change to a bag says
src/vision.js          pattern matching, names and tags
src/analysis.js        AI Analysis: possible duplicates, photos to turn
public/                index.html, app.js, styles.css, sw.js, manifest, icons
                       tags.js (groups, badges, colors), icons.js, bulk-edit.js
                       plans.js (activities, reminders)
                       bag-lists.js (your own lists, swiping between them)
                       archive.js (archiving, restoring and deleting a bag)
                       bag-picker.js (the page to name something and tick its bags)
                       duplicates.js (marking a bag as a duplicate)
                       analysis.js (the AI Analysis page, turning a photo)
                       bag-actions.js (the camera button's menu on a bag page)
                       review.js (bags held for review: blurry photos, or no bag in them)
                       camera.js (live camera), capture.js (saving photos, the queue)
                       photo-queue.js (the camera button's photos, shown in the corner)
                       item-add.js (items from photos or a typed list, and the queue that names them)
migrations/            D1 schema
scripts/provision.mjs  creates the D1 database and R2 bucket if missing
test/api.test.mjs      end-to-end API test against local wrangler dev
```

## Run locally

```sh
npm install
npm run dev        # http://localhost:8787, local D1 and R2
npm test
```

Local dev has no Workers AI, so matching is unavailable there. Tests use a stand-in (`test/worker.js`).

## Deploy

A merge to `main` deploys it (`.github/workflows/app.yml`). `npm run deploy` creates the D1 database and R2 bucket if they don't exist, applies migrations and deploys the Worker.

Don't deploy with `npx wrangler deploy` alone: it skips the migrations and leaves the placeholder database id in `wrangler.jsonc`.

## Sign-in

The app has no login of its own. **Cloudflare Access protects the whole Worker, and without it anyone with the address can read and change everything.** Manage it in the Worker's **Access** tab, and who can sign in under **Zero Trust > Access > Applications**.

A signed-out request from the app gets a 401, and the page reloads to show the sign-in. Bags opened before stay readable offline on that device.

## Later

Sheets of labels, FTS search and tags, finding an item by a photo of it, nested locations, multiple users via Cloudflare Access, queued offline edits.
