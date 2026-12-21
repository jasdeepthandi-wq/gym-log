# Gym Log

Personal workout tracker. Installable web app for iPhone (open in Safari, Share, Add to Home Screen). All data stays on the phone.

## Our List (`todo/`)

A shared to-do list for two phones, served from `todo/`. Data is stored in Firebase Firestore under `lists/{secret code}/items`; the secret code lives only in each person's link (after the `#`), never in this repo.

- `todo/config.js`: the Firebase web settings (public by design).
- `todo/firestore.rules`: paste into Firebase, Firestore, Rules.
- `todo/src/main.js`: the app code. After editing, run `npm install && npm run build` in `todo/src` to rebuild `todo/app.js`.
