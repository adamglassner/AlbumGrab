# KeepHawk – Photo & Video Downloader (Chrome + Edge)

*Formerly AlbumGrab.*

Save photos and whole albums from Facebook, Instagram, Reddit and almost any website straight into a folder you choose, with no save dialogs.
It uses your normal browser login, so it can save anything your account can already see.

## Install / update

**With the Bytehawk Studio Launcher (easiest):** open **Browser Extensions**, click **Download** on KeepHawk, then **Add to browser** and follow the steps. The launcher keeps KeepHawk up to date in the same folder, so your browser picks up each new version.

**By hand:**

1. Download `KeepHawk-<version>.zip` from [Releases](https://github.com/adamglassner/AlbumGrab/releases) and unzip it into a folder you'll keep, for example `Documents\KeepHawk`. If you're updating, replace the old files.
2. Open `chrome://extensions` (Chrome) or `edge://extensions` (Edge).
3. Turn on **Developer mode**.
4. If you installed version 1, click **Remove** on it first. Then click **Load unpacked** and pick that folder.
5. Pin the icon (puzzle-piece menu → pin).

## Use it

1. Go to the photos you want (see the table below).
2. Click the KeepHawk icon. A panel opens on the side of the browser and stays open while you browse.
3. Under **Save to**, choose **A folder I choose** and pick a folder, e.g. `Pictures\Family`.
   The first time, the browser asks you to allow saving there; pick **Allow on every visit** so it won't ask again.
4. Press **Start download**. You'll see a live count and thumbnails as photos are saved. Use **Pause** or **Stop** at any time.

| Site | Mode | Open this first |
|---|---|---|
| Facebook | ✨ Open each photo – full size | An album or someone's **Photos** tab, and **start from the page itself**, not an open photo. KeepHawk scrolls to the bottom to list every photo, opens each one at full size, then checks the list and opens any it missed until every photo on the page is saved. |
| Instagram | ✨ Open each photo – full size | A profile or a post. It saves every post and every slide. Videos are skipped. |
| Reddit | 🧡 Whole subreddit / user / post | `r/…`, `u/…` or a post. Gets the original files, galleries included. |
| Any site | ✨ Open each photo – full size | Any gallery page. It follows each thumbnail to the full-size photo: a direct link, the photo's own page, or the pop-up viewer. Use ⚡ Quick mode if you only want the pictures as shown on the page. |

**Keep the panel open while it runs.** Closing it stops the download. You can use other tabs, but leave the Facebook/Instagram tab itself alone while it's stepping through photos.

**If the page reloads by itself** (Facebook sometimes does this), KeepHawk goes back to the page you started on and carries on. Photos it already saved are skipped.

## Save button on photos & videos

On any site, point at a photo or video and a small **⬇ Save** button appears in its top-right corner. Click it to save just that one:

- **Photos** are saved at the largest size available. When a picture links straight to its full-size file, that file is saved.
- **Videos** are saved the same way as in a full download: the full-quality MP4 on Facebook, X, Instagram and Reddit, and the clip file on Twitch.
- Quick saves go into a **Quick saves** folder inside the place chosen under *Save to*. If KeepHawk can't use that folder right now (for example, after restarting the browser, before you've pressed Start once), they go to `Downloads\KeepHawk\Quick saves` instead.
- The button turns green with **Saved**, or orange with **Can't save**. Point at an orange button to see why, for example a streamed video with no single file.

**Turning it on or off**, in the KeepHawk panel's *Save button on photos & videos* card:

- **Show it on all sites** is the main switch, and it's on by default.
- **On this site:** choose **Show** or **Hide** for the site you're on. A site's own setting wins over the main switch. That means you can hide the button on a few sites, or turn it off everywhere and show it on just the sites you pick.
- **Sites with their own setting** lists every site you've changed. Click **Shown** or **Hidden** to switch it, or ✕ to go back to the all-sites setting.
- **On the page itself:** point at the Save button and a small **✕** appears next to it. Click it to hide the button on that site. A notice offers **Undo**.

## Videos

With **Include videos** on (it is by default), KeepHawk saves videos along with the photos:

| Site | How videos are saved |
|---|---|
| Facebook | Videos in albums, on a **Videos** tab, or a video's own page. For each one KeepHawk briefly opens the video's page in a background tab to find its full-quality MP4 (with sound), then saves it. |
| Instagram | Videos and reels, and every slide of a carousel, straight from Instagram's own data at full size. |
| Reddit | Reddit-hosted videos. When Reddit offers a ready-made MP4 with sound it's saved as one file; otherwise the video is saved together with a separate “(sound)” file, because Reddit stores them apart. GIFV links are saved as MP4. |
| X / Twitter | Videos and GIFs in posts on a profile, its Media tab, your timeline or a single post, at the best quality X offers (up to 4K), plus photos at full size. KeepHawk looks each post up through the public service behind X's embedded posts. Private (protected) posts can't be looked up. |
| Twitch | Clips: the clip you're watching, or every clip on a channel's Clips page (each is read from its own player in a background tab). |
| Any site | Video players, links to video files, and the video a page declares for sharing (`og:video`) or in its structured data (schema.org `VideoObject`). In “Open each photo” mode, a thumbnail that leads to a video page saves the video. |

**Not supported:** YouTube (it deliberately blocks downloads), live streams and Twitch past broadcasts. Videos streamed in small pieces with no single file are listed as “not saved”. Big videos are written straight to disk as they download, so they don't fill up memory.

## Skipped & not saved

After a download, the **Skipped & not saved** list shows everything KeepHawk didn't save and **why**: for example *Already in the folder*, *found twice*, *“Include videos” is off*, *this file type is switched off*, or *Couldn't download* (with the error). Click **Save** on any of them to save it anyway, **Try again** on a failed one, or **Save all**. Items that can't be saved, such as streamed videos, have an **Open** button to view them on the site.

## Options (under "More options")
- **File names:** `0001_photoID`, `Album 0001`, `date_0001`, `photoID` or `0001`.
- **Speed:** Careful, Normal or Fast. Use Careful for very large albums.
- **Skip photos already in the folder:** re-run an album later to grab only new photos. This needs a file name that includes the photo ID.
- **Each album in its own subfolder**, with the folder name editable.
- **Stop after N photos**, and a **minimum image size** for page mode.
- **File types:** JPG, PNG, WebP, GIF, other.
- **Info file:** a CSV with each photo's caption and links.
- **Progress bubble** shown on the page.
- **Save to Downloads instead:** this uses the browser's downloader. If the browser asks where to save each file, turn off "Ask where to save each file" in its settings, or use the folder option.

## Notes
- Facebook and Instagram change their pages often. If a mode stops early, open the photo where it stopped and press Start again. With "Skip photos already in the folder" on, nothing gets saved twice.
- If the folder dialog doesn't open inside the side panel, KeepHawk opens a small tab for picking the folder instead.
- Please respect the people in the photos. Use this for personal or family archiving, and ask before reposting someone else's pictures.

## Releasing

Bump `version` in `manifest.json` and push to `main`. The Release workflow packages `KeepHawk-<version>.zip` and publishes GitHub Release `v<version>`, which the Bytehawk Studio Launcher picks up.

© Bytehawk Studio
