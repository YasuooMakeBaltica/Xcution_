# Xcution

Members-only blog and chat for the crew. Members need an **invite code** from an admin to sign up.
Once they're in, they can post text, images and videos, comment on each other's posts, and talk in live group chats.

## Features

- **Invite-only signup:** username, password and a single-use invite code
- **Admin panel** (`/admin`):
  - generate invite codes, with an optional note and an option to make the new member an admin
  - see who used each code
  - revoke codes that haven't been used
  - **every member** on one card each: username, the invite code they signed up with and who made it,
    when they joined, their post count, and their **IP address** from sign-up and from their latest visit.
    Members who share an address are pointed out. Search by name, IP or code.
  - **ban** a member for 1 hour, 1 day, 3 days, 1 week, 30 days or for good, with an optional reason they see
    when they try to log in. A ban logs them out everywhere at once and cancels the invite codes they made but
    nobody used yet. It can also **block their IP addresses** for the same time (no new sign-ups or logins from
    there). An address an admin uses is never blocked. Bans and blocks end by themselves; **Unban** and
    **Unblock** end them early. Blocked addresses are listed in their own section.
  - **log a member out everywhere** (or log yourself out of your other devices)
  - **cancel the unused invite codes** a member made
  - set member **ranks** from a menu of the Discord roles, in their Discord colors:
    Lightborn, Xcutioner, Judge, Jury and Fullbringer
  - promote or demote admins
  - remove members
- **Posts:** title, text (links become clickable) and up to 8 images/videos each
  - images: JPG, PNG, GIF or WEBP, up to 10 MB each
  - videos: MP4, WEBM or MOV, up to 100 MB each
  - click an image to view it full screen
  - big photos are made smaller on the phone before uploading (2048 pixels on the longest side, profile pictures
    1024), which is faster on mobile data, lets photos over 10 MB through, and removes hidden details such as
    where a photo was taken. The same happens to pictures sent in chats, before they're encrypted.
  - pictures on Cloudinary are sent in the lightest format each browser supports (WebP or AVIF)
- **Reactions:** 🔥 💀 💯 😂 on every post, toggled instantly
- **Comments** on every post
- **Editing:** authors can fix their own posts (title and text) and comments, which then say "edited".
  Admins can delete anything but can't put words in someone else's mouth.
- **@mentions:** `@name` in a post or comment links to that member's profile, and is highlighted for the person mentioned.
  Typing `@` suggests names.
- **Search** (`/search`, or the box on the feed): finds posts by title or text, and members by name
- **Chats** (`/chats`), with messages showing up live without refreshing:
  - **Public:** every member
  - **Admins:** admins only
  - **Group chats:** any member can start one and add people. Only the people in it can see it, admins included.
    Anyone in a group can add people. The owner (or an admin in the group) can remove people, rename it or delete it.
  - text, plus up to 4 pictures/videos per message (up to 10 MB each, see below)
  - **reply** to a message (the reply shows a quote of it; click the quote to jump there)
  - **react** with an emoji (👍 ❤️ 😂 🔥 💀 😮); reactions are encrypted too
  - "**Ghost is typing…**" and "**Seen by** Rook and Boss" under the latest message
  - `@name` suggestions while typing, and mentions are highlighted
  - unread counts in the top bar and on the chat list
  - members delete their own messages; admins and group owners can delete any message in their chat
- **End-to-end encrypted chats:**
  - every chat is locked with a passphrase that people tell each other in person.
    Admins set it for Public and Admins; the group owner sets it for a group, and can change it later.
  - messages, pictures and videos are scrambled in the sender's browser (AES-256-GCM, key made from the
    passphrase with PBKDF2, 600,000 rounds) and unscrambled in the reader's browser.
    The database and Cloudinary only ever hold scrambled data, and the passphrase never leaves the device.
  - each device remembers the passphrase until you log out (or press "Forget passphrase on this device")
  - after a passphrase change, older messages stay readable for anyone who also knows the old one
  - still visible to the site: who is in which chat, chat names, when messages were sent, and the
    "X added Y" notes. Members can still screenshot, so only add people you trust.
  - encrypted files are stored as Cloudinary "raw" files, which the free plan caps at 10 MB each
  - chats need JavaScript to read and send messages
- **Voice and video calls** in any chat, up to 5 people:
  - the phone and camera buttons at the top of a chat start one; it rings the group on every page of the site
    they have open (Public and Admins calls show a quiet popup instead of ringing)
  - mute, camera on/off mid-call, "Bigger" to fill the chat box, a ring around whoever is talking
  - browsers connect straight to each other (WebRTC), so sound and video never pass through the site.
    The setup messages that do go through the site are encrypted with the chat passphrase first,
    so the site can't listen in or redirect a call.
  - leaving the chat page leaves the call; the chat notes when a call started and ended
  - on a few strict networks people can't connect without a relay, see [Calls on every network](#calls-on-every-network-optional)
- **Pinned posts:** admins pin announcements to the top of the feed (they get a 📌 Pinned label)
- **Profiles** at `/u/<username>`: profile picture, bio (up to 300 characters), rank, post and comment counts
- Members can delete their own posts and comments. Admins can delete anyone's.
- **Backups:** admins download everything (members, posts, chats, invite codes) as one file and can load it back,
  all from the Admin page. See [BACKUPS.md](BACKUPS.md), which also explains how to go back to an earlier version of the code.
- **Security:**
  - passwords are hashed with bcrypt
  - forms are protected against cross-site request forgery (CSRF)
  - repeated wrong logins, wrong current passwords and made-up invite codes are rate-limited
  - floods are slowed down: posts (10 per 10 minutes), comments (30 per 5 minutes), new groups (10 per hour),
    chat messages (12 per 10 seconds), reactions (30 per 10 seconds), call setup messages and open chat tabs (12 per member)
  - changing your password logs out your other devices, and removing a member logs them out everywhere
  - logging out closes that device's open chats; logged-out visitors only get a 1-day session
  - after logging in you're only ever sent to a page on this site
  - all user text is escaped, so nobody can inject scripts
  - a strict Content Security Policy (CSP) limits what pages can load
  - members' IP addresses are read from what Render and Cloudflare add, so a made-up address sent by a
    visitor is ignored. The sign-up page tells people that admins can see their IP address.
- **Installable app:** members can put the site on their home screen. It then opens full screen with the X icon,
  like any other app, and no app store is needed.
  - Android: **Install app** (top bar, pop-up or Account page) downloads the XCUTION app (`XCUTION.apk`).
    Open it and tap Install. Android may ask to allow Chrome to install apps, which is normal outside the Play Store.
    The app shows the live site full screen, so it never needs updating when the site changes (see `android/README.md`)
  - iPhone: in Safari, tap Share, then **Add to Home Screen**
  - on phones the menu is a tab bar along the bottom (Feed, Chats, Post, Search, You). **You** opens your
    profile, Account, Admin and Log out. The bar steps aside while you type, and isn't shown inside a chat.
  - in the app, pull down at the top of a page to refresh it (not while you're writing something)
  - the app stores only the site's look (styles, scripts, fonts, icons) and a "No connection" page on the phone.
    Pages, posts, chats and pictures always come fresh from the server.
- **Works without JavaScript**, and turns animations off for people who choose "reduce motion" on their device

## Look and feel

Clean and minimal: plain dark background, simple rounded cards and a light silver-gray accent. Headings use stencil
lettering, and the silver X logo looks worn/scuffed when big and clean when small. Animations are kept light: the logo stamps in with a shine,
cards fade in as you scroll, and reactions pop when you tap them.

- Fonts: [Big Shoulders Stencil Display and Big Shoulders Display](https://github.com/xotypeco/big_shoulders),
  bundled in `public/fonts/` under the SIL Open Font License (see `public/fonts/OFL-LICENSE.txt`).
- Discord server icons (512×512): `docs/brand/discord-icon.png` (clean) and `docs/brand/discord-icon-worn.png`.

## How it's hosted

| Part | Service | Cost |
|---|---|---|
| The app (Node.js + Express) | [Render](https://render.com) web service | Free |
| Database (accounts, posts, comments, codes, logins) | [Neon](https://neon.tech) Postgres | Free |
| Images & videos | [Cloudinary](https://cloudinary.com) | Free |
| Public landing page | GitHub Pages (`docs/` folder) | Free |

Render's free plan wipes its disk on every restart, so nothing is stored there. Everything lives in Neon and Cloudinary.
Free Render apps go to sleep after about 15 minutes with no visitors, and the first visit after that takes 30–60 seconds.
To avoid that, the site visits itself every 10 minutes on Render (using the `RENDER_EXTERNAL_URL` Render provides), so it stays awake.
Running all month uses about 744 of the 750 free hours Render gives each workspace, so keep it as your only free Render service
(or set `KEEP_AWAKE=off` to let it sleep again).

## Setup (one time, about 15 minutes)

### 1. Neon (database)
1. Sign up at neon.tech and create a project.
2. Copy the **connection string**. It looks like `postgresql://user:pass@ep-xxx.neon.tech/neondb?sslmode=require`.

### 2. Cloudinary (images & videos)
1. Sign up at cloudinary.com.
2. On the dashboard, copy the **API environment variable**. It looks like `cloudinary://123456:abcdef@your-cloud-name`.

### 3. Render (the app)
1. Sign up at render.com with your GitHub account.
2. Choose **New → Blueprint** and pick this repository. Render reads `render.yaml`.
3. Fill in the values it asks for:
   - `DATABASE_URL`: the Neon connection string
   - `CLOUDINARY_URL`: the Cloudinary variable
   - `ADMIN_SETUP_CODE`: any secret phrase you make up, e.g. `my-secret-boss-code`
   - `DISCORD_URL` (optional): your Discord invite link
   - `SESSION_SECRET` is generated for you.
4. Deploy. Your site will be at something like `https://xcution.onrender.com`.

### 4. Make yourself admin
1. Open your Render URL and go to **Join**.
2. Sign up, using your `ADMIN_SETUP_CODE` as the invite code. The **first** account created this way becomes an admin.
   After that, the setup code stops working.
3. Go to **Admin** to generate invite codes and send them to members on Discord.
   Tick **Makes them an admin** to create codes for other admins.

### 5. GitHub Pages landing page
1. In GitHub, open the repo's **Settings → Pages**.
2. Under **Source**, pick **Deploy from a branch**, choose your branch and set the folder to `/docs`.
3. The page links to the members area and the Android app at `https://xcution-6ufh.onrender.com`. If the Render
   address ever changes, update the two links in `docs/index.html`. To add a **Join the Discord** button, put your
   invite link in `DISCORD_URL` at the bottom of that file.

### Calls on every network (optional)
Calls work out of the box on most home Wi-Fi and phone networks. Some strict networks (offices, schools, a few
mobile carriers) block direct connections; people there see "Couldn't connect". A **TURN relay** fixes that: it passes
the call along, still encrypted, so it can't listen in either. Free ones exist (for example Metered's Open Relay or
Cloudflare's TURN service). Once you have one, add these in Render under **Environment**:
- `TURN_URL`: the relay address, e.g. `turn:relay.example.com:443?transport=tcp` (several can be separated by commas)
- `TURN_USERNAME` and `TURN_CREDENTIAL`: the login it gives you

Members' browsers need these to use the relay, so anyone logged in could see them. Use a relay account made just for this site.

## Running it on your own computer

You need Node.js 20+ and a Postgres database (a free Neon one works fine).

```bash
npm install
cp .env.example .env   # then fill in DATABASE_URL and ADMIN_SETUP_CODE
npm run dev            # http://localhost:3000
```

Without `CLOUDINARY_URL`, uploads are saved in the local `uploads/` folder. Only use that for testing.

## Automated tests

`npm test` clicks through the whole site in a real (hidden) browser: sign-up and invite codes, posts, ranks,
profiles, editing, mentions, search, encrypted chats and groups, backups, the installable app, the admin panel
(IP addresses, bans, IP blocks) and the security rules. About 450 checks, two or three minutes.

It needs a separate, empty Postgres database **only for tests**, because the tests wipe it each time.
Its name must contain `test`:

```bash
npx playwright install chromium   # once, downloads the test browser
TEST_DATABASE_URL=postgres://user:password@localhost:5432/xcution_test npm test
npm test -- security              # just one group: site, app, posts, chat, calls, security or admin
```

You can also put `TEST_DATABASE_URL` in your `.env` file instead of typing it each time.
The tests start their own copy of the site and never upload anything to Cloudinary.

## Project layout

```
src/server.js        app setup, security headers, sessions
src/routes/auth.js     signup (invite codes), login, logout
src/routes/account.js  profile picture, bio, change password
src/routes/posts.js    feed, posts, editing, uploads, reactions, pins, comments, search, profiles
src/members.js         member names for @mentions (cached for 30 seconds)
src/routes/admin.js    invite codes, ranks, bans, IP blocks and member management
src/bans.js            ban lengths, ban messages and IP block checks
src/client-ip.js       finds a visitor's real IP address behind Render and Cloudflare
src/routes/chats.js    chat pages, sending, live updates, group settings
src/chats.js           chat data and who-can-do-what rules
src/chat-hub.js        keeps track of open pages and pushes new messages and ringing calls to them
src/calls.js           who is in which call; passes on the (encrypted) call setup messages
public/lock.js         chat encryption in the browser (passphrase keys, scrambling, key storage)
public/call.js         calls in the browser (connections, mic, camera) and the ringing popup
src/service-worker.js  makes the site installable and shows the offline page (served at /sw.js)
src/backup.js          database backups (download and restore); scripts/ has npm run backup / restore
public/manifest.webmanifest  app name, colors and home-screen icons (public/icons/)
android/               the Android app (built file: public/download/xcution.apk)
src/uploads.js         shared upload handling (size and type limits)
src/db.js              database tables (created and upgraded automatically on start)
src/storage.js         Cloudinary / local file storage
views/                 page templates (EJS)
public/                CSS, browser JS, fonts, favicon
docs/                  GitHub Pages landing page + Discord icons
src/sessions.js        logs a member out of their other devices
test/                  automated tests (npm test); test/fixtures has a sample picture and video
```
