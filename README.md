# Live Prompter

Live Prompter is a page you add to the Home Screen of an iPhone or iPad. While you talk, it shows two panes at once:

- **Ordered** — walks the talk notes from the first point to the last, with the current point, the point up next, and Prev / Next.
- **Clues** — pulls the notes that match what you just said, with the file name and the page, slide, or paragraph.

There is no App Store install and nothing to sideload. The page is a website. Notes stay on the device for offline presenting. On the Vercel app, Cloud sync can copy sets, documents, beats, and guiding questions between iPhone and iPad.

## Put it on the Home Screen

Use **Safari**. Chrome on the iPhone cannot add this kind of Home Screen app.

1. Open [https://6z4dmg6hbc-ctrl.github.io/live-prompter/](https://6z4dmg6hbc-ctrl.github.io/live-prompter/) in Safari. Keep the slash at the end.
2. Tap the **Share** button.
3. Tap **Add to Home Screen**.
4. Leave **Open as Web App** on.
5. Tap **Add**.
6. Open **Live Prompter** from the new Home Screen icon, not from a bookmark in Safari. When a new version is published, the icon checks for it and reloads. To pull the latest copy yourself, tap the gear, then **Update app**. That reloads the app shell and keeps saved sets, notes, and settings. If the phone is offline, Update app says so and leaves the current copy in place.

The first time you open the page in a Safari tab, it shows those same steps. Close that note once the icon is on your Home Screen.

If the icon opens Safari instead of its own window, remove the icon and add it again with **Open as Web App** on.

## Before the meeting

Setup is grouped as Session, Ordered, Clues, Listening & speech, and Session actions. Tap a section header to collapse or expand it. The app remembers which sections are collapsed. Scroll that screen to reach every group.

Under Clues, **Fine-tune Clues** changes how spoken words pull notes. The defaults listen back 18 words, update quickly, and give less weight to earlier speech so a new topic can rise as soon as you say it. **Fast & Focused** applies that same snappy preset. **Reset Clues tuning to defaults** puts those controls back.

Under **Listening & speech**, **Speech engine** can be **Browser** (the phone's dictation) or **Grok AI (`grok-voice-transcribe-2.0`)**. Browser stays the default. Grok AI needs the Vercel app and the server `XAI_API_KEY`. That same server key unlocks **Direct xAI API**, **Enable live AI assist**, and **AI semantic Clues**. If the server key is missing, those options stay disabled and the app says **AI isn't set up on the server**. **Language** can be English, Russian, or English + Russian. The screen stays in English. English is the default. Russian notes and Russian speech work when Russian is selected. English + Russian listens in one language at a time and switches between them. iPhone and iPad cannot listen to both languages at the same moment, so a short phrase in the language it is not listening for can be missed until listening switches. The transcript stays.

1. Type the **goal** and the **audience**. Example: goal "Decide the Riverside outage window", audience "Ops managers".
2. Under **Ordered material**, tap **Add documents**. Pick the notes from the Files app. iCloud Drive, OneDrive, and Google Drive show up there when those apps are installed.
3. Safari cannot take a whole folder. Select the files you want. You can select more than one.
4. PDF, Word, PowerPoint, Pages, Keynote, Numbers, Excel, text, Markdown, CSV, RTF, and HTML work. Pages, Keynote, and Numbers files saved on a Mac, iPhone, or iPad are read on the phone. The Files list does not grey files out. If a file has no text Live Prompter can read, it still stays in the set and says to export it as PDF or Word. An older `.doc` or `.ppt` file is one of those. Each added resource can move **Up** or **Down**, or be dragged, to set its priority. Earlier resources rank higher in Prep and Clues. Tap a pasted note or file to open a readable preview, or tap a link to open it in a new tab.
5. Or paste a note into the box and tap **Add pasted notes**. The box grows as you paste. Tap **Expand** to make it most of the screen, then **Collapse** to shrink it. On a computer you can also drag the corner to change the height.
6. Or paste a webpage link and tap **Add webpage**. A bare host such as `example.com/article` becomes `https://`. When the Vercel helper is available, Live Prompter asks `/api/fetch-page` to read the page, which avoids browser CORS blocks. If that helper is missing or the phone is offline, it tries a direct browser fetch. If the site still cannot be read, the app asks you to paste the text or save the page as a PDF.
7. Name a set (for example "September outage") and tap **Add set** when the next meeting should not use this meeting's files. **Remove** drops one file. **Delete this set** drops the set. The **Source set** is where new documents go. When more than one Ordered set exists, open **Also include** and check the other sets to walk them together.
8. Clues starts on **Use the same material as Ordered**. If the clues should come from other files, choose **Use its own material**. That opens **Clues material**, with its own sets, uploads, paste box, and webpage link. Adding or removing a Clues document does not change the Ordered set. When more than one Clues set exists, open **Also include** and check the other Clues sets to search them together.
9. Under Ordered material, **AI organize into beats** can turn the included Ordered sets into short speaking beats. If text is still in **Paste text or notes**, that paste is saved first. The original documents stay in the set. Ordered and **Export complete slides** then use the new beats file as well. **Include AI guiding questions** is optional. Turn it on before organizing if you want questions for each beat. Questions follow the beat heading, so an earlier original note does not pick up another beat's questions. On the Clues pane, **Guiding Qs** shows those questions beside or below the Clues cards, and **Hide Qs** puts them away. Clues lists the questions by beat heading and, while live Clues are showing, lifts the beats that match the cards or recent speech. **Include synonym & bilingual triggers** is also optional. Turn it on before organizing if you want each beat to keep a short list of synonym, paraphrase, and English/Russian trigger keywords. Those triggers stay off the visible beat text.

Under **AI assistant (Grok)**, **Prep AI mode** chooses how those beats are organized:

- **Grok Bot (default, no API key)** sends a compact job to a Grok Bot webhook. The phone polls until the beats file is ready. No xAI key is required. The job payload includes `includeGuidingQuestions` and `includeTriggerKeywords`. When guiding questions are requested, the callback should return `markdown` plus `guidingQuestions`: an array of `{ beatIndex, heading, questions }`. When synonym triggers are requested, the callback should also return `beatTriggers`: an array of `{ beatIndex, heading, triggers }`.
- **Direct xAI API (fast)** calls Grok on Vercel. Switch to this whenever the server `XAI_API_KEY` is configured. Direct xAI prep can return per-beat `guidingQuestions` when **Include AI guiding questions** is on, and per-beat `triggers` when **Include synonym & bilingual triggers** is on.

If the server does not already have `PROMPTER_WEBHOOK_URL` and `PROMPTER_WEBHOOK_KEY`, Setup shows **Webhook URL** and **Webhook Key**. Those values stay in this browser. When the server is configured, Setup shows **Connected via server**. Open **Settings** to copy the saved Grok Bot webhook URL, or to show and copy the saved webhook key, when you need them on another device or on Vercel.

The status line says whether Grok Bot prep is ready, whether direct xAI is ready, or that the phone is offline. **Clues** stay on the phone with local BM25 keyword search. **Enable live AI assist** stays off by default. Turn it on only when you want meaning-based clues, and it activates when the server `XAI_API_KEY` is configured. If live AI is off, slow, or unavailable, Clues keeps the local keyword search. If the server key is missing, AI options stay disabled and the app says **AI isn't set up on the server**.

**AI semantic Clues** is a separate Settings toggle and stays off by default. When it is on, `/api/live-assist` uses the same xAI key path as live AI assist and can pin matching Clues cards by meaning, including paraphrases and English/Russian. Those cards show a small **AI** badge and drop off as you move on. Local BM25 Clues still appear immediately. When the toggle is off, no semantic clue requests are made.

**Use synonym & bilingual triggers** is also off by default. Turn it on in Setup under Clues, or in Settings, after Prep has saved triggers. Local BM25 then indexes those keywords so a paraphrase or the other language can surface the right card with no live delay. When it is off, saved triggers are ignored.

## During the meeting

Tap **Start listening**. The setup screen steps aside. What you are saying, Ordered, and Clues fill the screen. **Open prompts without listening** opens the same panes and does not turn the microphone on. **Setup** brings the goal, audience, and documents back. **Back to prompts** returns to the panes. **Stop** turns the microphone off and leaves the panes up. **Start listening** turns it back on without losing the Ordered step or the Clues on screen.

With listening off, Ordered moves with Prev and Next. If Ordered is set to Timed, the timer still advances. Speak-through waits until listening is on, and the Ordered pane says to use Prev or Next. Clues uses the search box: type a topic and the matching notes appear. The Hearing strip says **Listening off**. Use the **Start listening** button at the bottom to turn the microphone back on.

If you tap **Start listening** while the phone is offline, or live listening fails because there is no connection, the Hearing strip says that live listening needs an internet connection. Ordered still works with Prev, Next, or Timed. Clues still works if you type a search.

**Ordered** walks the notes from the first point to the last. Each step is a speaking beat: the heading stays with the lines under it, and the pane shows the step you are on, the point up next, and Prev / Next. In Setup, Ordered can wait until you have talked through the point, or move on a timer.

**Clues** pulls the notes that match whatever you just said. Matches start after a couple of words and follow the latest part of the talk. The search box at the top of Clues looks up a word yourself, and clearing it goes back to live matching. The search icon in the Clues header hides that box and the line under it, and shows them again. The app remembers that choice and syncs it with the other settings. If guiding questions were generated, **Guiding Qs** opens them as their own pane beside or below the Clues cards, grouped by beat. The beats that match the current Clues or recent speech move to the top. **Hide Qs** puts the questions away. **Collapse** shrinks Guiding questions to a slim header, and **Show** opens them again. Tap a question to mark it asked. **Start a fresh session** clears those marks. In Setup, Clues can auto-search as you speak, and it can focus on just what you said or on recent context. When Clues has its own material, that search uses those documents. Otherwise it uses the Ordered material. **Ordered: AI beats only** is on by default. Ordered then steps only through **AI organized beats.md**, and the step count and Prev / Next cover those beats. The Ordered header has **AI beats** and **Original** so you can switch while prompting. Original notes, files, and links stay in the set for Clues. If no AI beats exist yet, Ordered shows every resource and says to run AI organize. AI organize includes every original resource, in priority order, and splits a long set instead of dropping a later note. If a resource is added, removed, edited, or reordered after that, Ordered and Setup say **AI beats are out of date** and offer **Re-organize**.

On an iPad, and on a phone held sideways, Ordered sits on the left and Clues sits on the right. Drag the handle between those panes to give Ordered or Clues more width. Double-tap the handle to restore the even split. When Guiding Qs is open, drag the handle between the Clues cards and the questions to change that section. On an iPhone held upright, Ordered, Clues, and Guiding questions stack, and the same handles drag up or down. The app remembers those sizes for portrait and landscape. Tap **Expand** on a pane, or double-tap its header, to give that section the whole prompting area, then **Restore** to bring the other panes back. **Full screen** is optional and stays off until you tap it. Full screen hides the title bar so Ordered and Clues get more height. The bottom bar keeps one **Start listening** / **Stop** button and one **Full screen** / **Exit full screen** button. Tap **Exit full screen**, or press Escape, to bring the title bar back. Each pane scrolls on its own. The words you just said stay in the strip above the panes.

The line under the title tells you which listening mode is on:

- **Live captions** — the phone's own dictation. Turn on Dictation (or Siri) in iOS Settings if this stays silent.
- **Cloud transcription** — live captions are not available, so the app records a few seconds at a time and sends each clip to the transcription address in Settings. If captions were blocked after you tapped Start, tap Start once more. iOS only turns the microphone on from that tap.
- **Needs a transcription address** — live captions are blocked and no transcription address is saved. Add one in Settings, then tap **Start listening** again. Or open the page in the Safari tab, where live captions usually work without that address.

Clip transcription needs an OpenAI-compatible transcription address and its own key. Leave that address blank when live captions work. The transcription key stays on this device.

**Pin** keeps a Clues card on screen. If the microphone is blocked, that message shows at the top of the live screen.

The screen tries to stay awake while you are listening. iOS can still lock if Low Power Mode or the system refuses.

## After the meeting

Under **Session actions**, tap **Export notes**. iOS opens the share sheet with a Markdown file of the transcript, the Ordered points that were shown, and the Clues that were shown. If sharing files is not available, the app shares the text or downloads the file.

Tap **Export complete slides** to save the whole Ordered deck, including points that were not shown in this session. Combined Ordered sets export together. The file is a self-contained HTML slide deck. Open it on the phone, tap or use the arrow keys to move, and use Print to save a PDF. It works offline and uses the same share sheet, with a download fallback.

**Export library backup** saves every Ordered and Clues set, with the documents and library details, as a JSON file. **Import backup** loads that file, adds sets the phone does not already have, skips a document that is already in the matching set, and reports what was restored. Import does not delete unrelated sets.

On the Vercel app, **Settings** includes **Cloud sync**. The status line shows whether the library is synced, syncing, saved locally while offline, or unavailable. **Sync now** runs a sync immediately. Sync keeps working from the notes already on the phone, then copies library changes in the background, including guiding questions, beat triggers, and the non-secret Clues toggles. Device-only secrets such as the transcription key, webhook key, and passcode stay on that device. Resource order is saved with the library and syncs with backups and Cloud sync.

**Start a fresh session** stops listening, clears the transcript, cards, goal, audience, and unsaved paste boxes, and returns Ordered to the first point. Saved sets and documents stay. The status line says **Started a fresh session.**

## When the phone is offline

Open the app once while you are online so it can store itself. After that it can open with no signal. Ordered and Clues still use the notes already on the phone. Live listening needs a connection unless the phone's own dictation can run without one. Adding a webpage also needs a connection. iOS may delete the saved copy if the app is unused for a long time; open it once online and it saves again.

## Deploy on Vercel with Grok

The same static files still work on GitHub Pages and with `python3 scripts/serve.py`. AI organize and Webpage Link need the Vercel functions in `api/`. Open [https://live-prompter-sandy.vercel.app](https://live-prompter-sandy.vercel.app) for those features. A GitHub Pages copy shows that Vercel link instead of `Request failed (405)`.

1. Import this repo into Vercel. Leave the root as the project root. No build command is required.
2. Add environment variables:
   - `PROMPTER_WEBHOOK_URL` — Grok Bot automation webhook. Used for prep-time beat organizing with no xAI key.
   - `PROMPTER_WEBHOOK_KEY` — bearer key for that webhook. It stays on the server.
   - `BLOB_READ_WRITE_TOKEN` — optional private Vercel Blob token for async prep jobs and Cloud sync. Without it, local and test runs store prep jobs in a temp folder, and Cloud sync reports that it is unavailable.
   - `XAI_API_KEY` — optional xAI key for Direct xAI API prep, live AI clues, AI semantic Clues, and Grok AI transcription. It stays on the server and is never sent to the browser. The app does not ask for a device xAI key.
   - `XAI_MODEL` — optional. The default is `grok-4.3`.
   - `APP_PASSCODE` — optional. When set, `/api/ai/*`, `/api/fetch-page`, `/api/library`, `/api/stt`, and `POST /api/prep-jobs` require the `x-app-passcode` header. Enter the same passcode in Setup.
3. Deploy. Open the Vercel URL, then add that page to the Home Screen if you want the app window.

`GET /api/health` reports whether the xAI key, Grok Bot webhook, Blob token, and passcode are configured. The Grok key and webhook key are not stored in this repo.

## Where it lives

The live app with AI is [https://live-prompter-sandy.vercel.app](https://live-prompter-sandy.vercel.app). GitHub Pages still serves a static copy at [https://6z4dmg6hbc-ctrl.github.io/live-prompter/](https://6z4dmg6hbc-ctrl.github.io/live-prompter/) from the root of `main` on [github.com/6z4dmg6hbc-ctrl/live-prompter](https://github.com/6z4dmg6hbc-ctrl/live-prompter). The `.nojekyll` file tells Pages to publish the files as they are. AI organize and Webpage Link need the Vercel app.

## For someone updating the page

The site is the files at the root of this repo. No build step is required to serve it. Paths are relative, so they work under `/live-prompter/`.

On a computer, from this folder:

```bash
python3 scripts/serve.py
```

Then open `http://127.0.0.1:8080/`. Opening `index.html` as a file will not work.

```bash
npm install
npm test
npm run demo
```

`npm test` checks document reading, search, Clues material, settings storage, library backup, Cloud sync, slide export, webpage links, offline listening, the Vercel AI routes, Grok Bot prep jobs, and that no API key is stored in the repo. `npm run demo` needs Google Chrome. It loads the sample notes in `samples/`, feeds a made-up transcript, and writes screenshots to `docs/screenshots/`.

When you add or rename a file the page loads, add it to the list in `sw.js` and change `CACHE_VERSION`. Otherwise phones keep the old copy.

PDF reading uses PDF.js (Apache 2.0), stored under `vendor/pdfjs/`. Word and PowerPoint are read in the page. Search is a keyword index (BM25) on the phone, including spoken numbers such as "one hundred twelve" matching `112`. Notes stay on the phone unless you use Grok Bot prep or the optional Vercel AI routes, which send only the compact prep or clue request needed for that call.
