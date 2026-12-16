# Skyrocket setup guide

This gets Skyrocket live at **https://abhi1628.github.io/skyrocket/** with a free Supabase database. It takes about 15 minutes, plus 10 more if you add Google sign-in. You don't need to install anything.

Supabase moves its menus around from time to time. If a name below doesn't match exactly, look for the closest one.

---

## Step 1. Create the Supabase project

1. Go to [supabase.com](https://supabase.com) and sign in (signing in with GitHub is easiest).
2. Click **New project**. Name it `skyrocket`, make up a database password (save it somewhere, though the game doesn't need it), pick the region closest to your players (for India: **Mumbai**), and keep the **Free** plan.
3. Wait a minute or two for the project to start.

## Step 2. Create the database

1. In your project, open **SQL Editor** in the left sidebar.
2. Click **New query**.
3. Open [`supabase/setup.sql`](supabase/setup.sql) in this repo, copy all of it, paste it into the editor and click **Run**.
4. You should see "Success. No rows returned". If Supabase warns that the query includes destructive operations, that's expected (the script removes old versions of its own rules before recreating them). Confirm to run it.

You can run the script again any time, for example after an update. It keeps players and their credits.

## Step 3. Turn on guest play

Players start as guests instantly, with no sign-up form.

1. Open **Authentication** → **Sign In / Providers**.
2. Under **User Signups**, turn on **Allow anonymous sign-ins**.
3. Turn on **Allow manual linking** as well. This lets guests save their progress to Google later.
4. Click **Save changes**.

## Step 4. Connect the game to your project

1. Click **Connect** at the top of the dashboard, or open **Project Settings** → **API Keys**.
2. Copy two values:
   - **Project URL**, which looks like `https://abcdefgh.supabase.co`
   - the **Publishable key** (starts with `sb_publishable_`). On older projects this is called the **anon public** key. Either works.
3. On GitHub, open [`config.js`](config.js) in this repo, click the pencil icon (Edit), and replace the two placeholders:

   ```js
   window.SKYROCKET_CONFIG = {
     SUPABASE_URL: 'https://abcdefgh.supabase.co',
     SUPABASE_KEY: 'sb_publishable_...'
   };
   ```

4. Click **Commit changes**.

> **Is it safe to put this key in a public repo?** Yes. The publishable key is meant to be public, because every visitor's browser needs it. The database rules from step 2 decide what it can do: players can only read the game and act through checked functions. **Never** put the `service_role` or `secret` key in this repo.

## Step 5. Turn on GitHub Pages

1. In this repo on GitHub, open **Settings** → **Pages**.
2. Under **Build and deployment**, set **Source** to **Deploy from a branch**.
3. Choose branch **main** and folder **/ (root)**, then click **Save**.
4. After a minute or two, the game is live at **https://abhi1628.github.io/skyrocket/**. Every change you commit to `main` goes live automatically within a minute or two.

## Step 6. Tell Supabase where the game lives

This is needed for sign-in links and Google sign-in to return to the right page.

1. In Supabase, open **Authentication** → **URL Configuration**.
2. Set **Site URL** to `https://abhi1628.github.io/skyrocket/`
3. Under **Redirect URLs**, click **Add URL** and add `https://abhi1628.github.io/skyrocket/**`
4. Save.

Open the game now. You should get credits and see the countdown to the first launch.

## Step 7. Make yourself an admin

Do step 6 first, or the sign-in link will open the wrong page.

1. Open **https://abhi1628.github.io/skyrocket/admin.html**.
2. Type **the email address you use to log in to Supabase** and click **Send link**. (Supabase's free built-in email only sends to people on your Supabase account, so another address won't receive it. It also sends only a few emails per hour, so don't click Send repeatedly.)
3. Open the email "Your Magic Link" (check spam) and click **Log In** on the same device and browser. You land back on the admin page.
4. The page says **Not an admin yet** and shows a short SQL command that contains your user ID. Click **Copy**.
5. In Supabase, open **SQL Editor** → **New query**, paste it and click **Run**. It should say "Success".
6. Reload the admin page. You now see mission control.

The **Sign in with Google** button only appears once you've set up Google (optional section below). Until then, use the email link.

From the admin page you can pause and resume launches, change bet limits, the house edge and starting credits, search players, add or remove credits, ban players from betting, and see every launch's result.

---

## Optional: Google sign-in ("Save progress")

Guests can already play. Google lets them keep their progress and play on any device. If you skip this, the **Save progress** button tells players it isn't set up yet.

**A. Create Google credentials**

1. Go to [console.cloud.google.com](https://console.cloud.google.com) and create a project (name it `Skyrocket`).
2. Open **Google Auth Platform** (or **APIs & Services** → **OAuth consent screen**) and click **Get started**. Enter the app name `Skyrocket` and your email, choose **External** as the audience, and finish.
3. Open **Clients** (or **Credentials**) → **Create client** → **Web application**.
4. Under **Authorized JavaScript origins**, add `https://abhi1628.github.io`
5. Under **Authorized redirect URIs**, add the callback URL shown in Supabase (**Authentication** → **Sign In / Providers** → **Google**). It looks like `https://abcdefgh.supabase.co/auth/v1/callback`.
6. Click **Create** and copy the **Client ID** and **Client secret**.
7. Back on **Google Auth Platform** → **Audience**, click **Publish app** so that anyone can sign in, not just test users.

**B. Turn it on in Supabase**

1. Open **Authentication** → **Sign In / Providers** → **Google**.
2. Turn it on, paste the Client ID and Client secret, and save.

Now **Save progress** → **Continue with Google** turns a guest into a saved account, keeping their credits and level. A player who already saved on another device can choose **Sign in instead**.

---

## How it works (short version)

- **GitHub Pages** serves the files in this repo: `index.html` (the game), `admin.html` (mission control), and the `assets` folder.
- **Supabase** stores players, credits, launches and bets, and decides every crash point in secret. Browsers never see a crash point until the rocket has exploded.
- Browsers ask the database for the time and the launch state about once a second. The first request after a rocket explodes reveals the crash, pays out the bets, and schedules the next launch. Supabase Realtime pushes the result to every player. No extra server is needed, and the free tier is enough.
- Bets, cash outs and stage drops are checked against the database clock, so nobody can fake a win from their browser.
- Launches run only while someone has the game open.

## Free tier notes

- A free Supabase project **pauses after about a week with no visits**. If that happens, open the Supabase dashboard and click **Restore**.
- Supabase limits how many new guests one network can create per hour (30 by default, in **Authentication** → **Rate Limits**). That's plenty for normal play.
- Launch history grows over time. Use **Delete launches older than 30 days** on the admin page now and then.

## Troubleshooting

| What you see | Fix |
| --- | --- |
| "Almost ready for launch" | `config.js` still has placeholders (step 4). |
| "Guest play is switched off" | Turn on anonymous sign-ins (step 3). |
| "The database isn't set up yet" | Run `supabase/setup.sql` (step 2). |
| Stuck on "Connecting" | Check that the URL and key in `config.js` are right, and that the Supabase project isn't paused. |
| A page showing `provider is not enabled` | Google isn't switched on in Supabase yet. Use the email link, or do the Google section below. |
| The email link opens `localhost` or an error page | Set the Site URL and Redirect URLs (step 6), then send a new link. |
| Google returns to an error page | Check the redirect URLs in steps 6 and A5. |
| "Google linking isn't switched on yet" | Turn on **Allow manual linking** (step 3). |

Skyrocket uses play credits only. Nothing can be bought, deposited or withdrawn.
