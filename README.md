# Live Prompter

Live Prompter is a page you add to the Home Screen of an iPhone or iPad. While you talk, it shows two things:

- **From your material** — lines from the notes you added, with the file name and the page, slide, or paragraph.
- **Grok suggestions** — a short warning, an answer, the next point, or a wording change, based on what you just said and those notes.

There is no App Store install and nothing to sideload. The page is a website. Your notes and your API key stay on the phone.

## Put it on the Home Screen

Use **Safari**. Chrome on the iPhone cannot add this kind of Home Screen app.

1. Open [https://6z4dmg6hbc-ctrl.github.io/live-prompter/](https://6z4dmg6hbc-ctrl.github.io/live-prompter/) in Safari. Keep the slash at the end.
2. Tap the **Share** button.
3. Tap **Add to Home Screen**.
4. Leave **Open as Web App** on.
5. Tap **Add**.
6. Open **Live Prompter** from the new Home Screen icon, not from a bookmark in Safari. When a new version is published, the icon checks for it and reloads.

The first time you open the page in a Safari tab, it shows those same steps. Close that note once the icon is on your Home Screen.

If the icon opens Safari instead of its own window, remove the icon and add it again with **Open as Web App** on.

## Get a Grok key

Suggestions need a key from xAI. The key is typed into the phone and saved only on that phone.

1. On a computer, open [https://console.x.ai](https://console.x.ai) and sign in.
2. Create an API key and copy it. You will not be able to see the whole key again.
3. On the phone, open Live Prompter and tap the gear.
4. Paste the key into **Grok API key**.
5. Leave **Connection address** as `https://api.x.ai/v1`.
6. Leave **Model** as `grok-4.7` unless you were told to use a different one.
7. Tap **Test Grok**. It should say that Grok answered.
8. Tap **Done**.

**Forget key** removes it from this phone. The key is not in the app, and it is not sent anywhere until you tap **Test Grok** or **Start listening**.

## Before the meeting

1. Type the **goal** and the **audience**. Example: goal "Decide the Riverside outage window", audience "Ops managers".
2. Under the document line, tap **Choose files**. Pick the notes from the Files app. iCloud Drive, OneDrive, and Google Drive show up there when those apps are installed.
3. Safari cannot take a whole folder. Select the files you want. You can select more than one.
4. PDF, Word, PowerPoint, Pages, Keynote, Numbers, Excel, text, Markdown, CSV, RTF, and HTML work. Pages, Keynote, and Numbers files saved on a Mac, iPhone, or iPad are read on the phone. The Files list does not grey files out. If a file has no text Live Prompter can read, it still stays in the set and says to export it as PDF or Word. An older `.doc` or `.ppt` file is one of those.
5. Or paste a note into the box and tap **Add pasted note**.
6. Name a set (for example "September outage") and tap **New set** when the next meeting should not use this meeting's files. **Remove** drops one file. **Delete this set** drops the set.

## During the meeting

Tap the big **Start listening** button. The setup screen steps aside. What you are saying and the prompt cards fill the phone. **Setup** brings the goal, audience, and documents back. **Back to prompts** returns to the cards. **Stop** turns the microphone off and leaves the cards up.

**Ordered** walks the notes from the first point to the last. Each step is a speaking beat: the heading stays with the lines under it, and the material pane shows the step you are on, the point up next, and Prev / Next. In Setup, Ordered can wait until you have talked through the point, or move on a timer. **Clues** pulls the notes that match whatever you just said, which fits a meeting or questions. Matches start after a couple of words and follow the latest part of the talk. The search box at the top of the clues looks up a word yourself, and clearing it goes back to live matching. In Setup, Clues can auto-search as you speak, and it can focus on just what you said or on recent context. Choose the mode in Setup. The live screen shows only that mode, and switching does not clear what was heard.

The line under the title tells you which listening mode is on:

- **Live captions** — the phone's own dictation. Turn on Dictation (or Siri) in iOS Settings if this stays silent.
- **Cloud transcription** — live captions are not available, so the app records a few seconds at a time and sends each clip to the transcription address in Settings. If captions were blocked after you tapped Start, tap Start once more. iOS only turns the microphone on from that tap.
- **Needs a transcription address** — live captions are blocked and no transcription address is saved. Add one in Settings, then tap **Start listening** again. Or open the page in the Safari tab, where live captions usually work without that address.

Grok's own API does not take those short recordings. On 16 December 2026, `https://api.x.ai/v1/audio/transcriptions` answered **404**. If you need cloud transcription, the transcription address has to be a different OpenAI-compatible service, with its own key. Leave that address blank when live captions work.

On an iPad in landscape or portrait, the two panes sit side by side. On an iPhone, swipe sideways or tap **From your material** and **Grok suggestions**. The words you just said stay in the strip above the cards.

**Update every** is how often Grok is asked. The first note arrives after a few seconds, then on that interval. **Update now** asks immediately. **Pin** keeps a card on screen. If the key is missing, the microphone is blocked, or Grok cannot be reached, that message shows at the top of the live screen.

The screen tries to stay awake while you are listening. iOS can still lock if Low Power Mode or the system refuses.

## After the meeting

Tap **Export notes**. iOS opens the share sheet with a Markdown file of the transcript, the material that was shown, and the suggestions. If sharing files is not available, the app shares the text or downloads the file.

**New session** clears the transcript and the cards. It does not delete your files.

## When the phone is offline

Open the app once while you are online so it can store itself. After that it can open with no signal. **From your material** still searches the notes already on the phone. **Grok suggestions** need the internet, and the pane says so. iOS may delete the saved copy if the app is unused for a long time; open it once online and it saves again.

## Calling Grok from the phone

Checked on 16 December 2026: a browser request to `https://api.x.ai/v1/chat/completions` came back with `Access-Control-Allow-Origin: *`. Safari can call Grok directly. You do not need a server for the normal setup.

If a connection is refused in the browser later, or you point the app at a server that blocks Safari, host the small proxy in the `proxy/` folder on your own Cloudflare account and paste that worker's address (ending in `/v1`) into **Connection address**. Steps are in [proxy/README.md](proxy/README.md). The app does not depend on a server run for you. Do not send the key through a proxy you did not deploy yourself. The worker can see the key, because it forwards it.

A local address such as `http://192.168.1.20:11434/v1` will not work from the installed app. The Home Screen app is HTTPS, and iOS blocks an HTTPS page from calling a plain HTTP address. A local model has to be served with HTTPS.

## Where it lives

The page is [https://6z4dmg6hbc-ctrl.github.io/live-prompter/](https://6z4dmg6hbc-ctrl.github.io/live-prompter/). GitHub Pages serves the root of `main` on [github.com/6z4dmg6hbc-ctrl/live-prompter](https://github.com/6z4dmg6hbc-ctrl/live-prompter). The `.nojekyll` file tells Pages to publish the files as they are.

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

`npm test` checks document reading, search, the suggestion request, settings storage, and that no API key is stored in the repo. `npm run demo` needs Google Chrome. It loads the sample notes in `samples/`, feeds a made-up transcript, and writes screenshots to `docs/screenshots/`.

When you add or rename a file the page loads, add it to the list in `sw.js` and change `CACHE_VERSION`. Otherwise phones keep the old copy.

PDF reading uses PDF.js (Apache 2.0), stored under `vendor/pdfjs/`. Word and PowerPoint are read in the page. Search is a keyword index (BM25) on the phone, including spoken numbers such as "one hundred twelve" matching `112`. Nothing in the library is uploaded. Grok only receives the short excerpts that matched, plus the goal, the audience, and the recent transcript.
