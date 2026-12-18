# Xcution

Members-only blog for the crew. Members need an **invite code** from an admin to sign up.
Once they're in, they can post text, images and videos, and comment on each other's posts.

## Features

- **Invite-only signup:** username, password and a single-use invite code
- **Admin panel** (`/admin`):
  - generate invite codes, with an optional note and an option to make the new member an admin
  - see who used each code
  - revoke codes that haven't been used
  - promote or demote admins
  - remove members
- **Posts:** title, text (links become clickable) and up to 8 images/videos each
  - images: JPG, PNG, GIF or WEBP, up to 10 MB each
  - videos: MP4, WEBM or MOV, up to 100 MB each
- **Comments** on every post
- **Profiles** at `/u/<username>`
- Members can delete their own posts and comments. Admins can delete anyone's.
- **Security:**
  - passwords are hashed with bcrypt
  - forms are protected against cross-site request forgery (CSRF)
  - repeated wrong logins are rate-limited
  - all user text is escaped, so nobody can inject scripts
  - a strict Content Security Policy (CSP) limits what pages can load

## How it's hosted

| Part | Service | Cost |
|---|---|---|
| The app (Node.js + Express) | [Render](https://render.com) web service | Free |
| Database (accounts, posts, comments, codes, logins) | [Neon](https://neon.tech) Postgres | Free |
| Images & videos | [Cloudinary](https://cloudinary.com) | Free |
| Public landing page | GitHub Pages (`docs/` folder) | Free |

Render's free plan wipes its disk on every restart, so nothing is stored there. Everything lives in Neon and Cloudinary.
Free Render apps go to sleep after about 15 minutes with no visitors. The first visit after that takes 30–60 seconds while the app wakes up.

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
3. Edit `docs/index.html` and fill in `MEMBERS_URL` (your Render URL) and `DISCORD_URL`.
   Until `MEMBERS_URL` is set, the page shows "Members area coming soon".

## Running it on your own computer

You need Node.js 20+ and a Postgres database (a free Neon one works fine).

```bash
npm install
cp .env.example .env   # then fill in DATABASE_URL and ADMIN_SETUP_CODE
npm run dev            # http://localhost:3000
```

Without `CLOUDINARY_URL`, uploads are saved in the local `uploads/` folder. Only use that for testing.

## Project layout

```
src/server.js        app setup, security headers, sessions
src/routes/auth.js   signup (invite codes), login, logout, change password
src/routes/posts.js  feed, posts, uploads, comments, profiles
src/routes/admin.js  invite codes and member management
src/db.js            database tables (created automatically on start)
src/storage.js       Cloudinary / local file storage
views/               page templates (EJS)
public/              CSS and browser JS
docs/                GitHub Pages landing page
```
