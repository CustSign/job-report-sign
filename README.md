# Job Report Sign

An offline app for filling in and signing Sinico job reports on an Android phone.
Reports are processed only on the device. They are never uploaded anywhere.

## One-time setup (about 15 minutes, on a computer)

The app has to be put online **once** so your phone can install it. After that it runs offline.
GitHub Pages hosts it for free.

1. Go to **github.com** and create a free account.
2. Click **+** (top right) → **New repository**.
   - Repository name: `job-report-sign`
   - Choose **Public** (only the app's code is public; your reports never go there)
   - Click **Create repository**.
3. On the next page, click the link **uploading an existing file**.
4. Unzip `job-report-sign.zip`. Open the unzipped folder, select **all the files inside it**
   (there are no sub-folders) and drag them onto the GitHub page, or use "choose your files".
   Wait for all files to finish uploading, then click **Commit changes**.
5. Go to **Settings** → **Pages** (left menu).
   Under **Branch**, choose **main** and **/(root)**, then click **Save**.
6. Wait 1–2 minutes and refresh. The page shows your app's address, like
   `https://YOUR-USERNAME.github.io/job-report-sign/`

## Install on your Galaxy S26 Ultra

1. Open that address in **Chrome** on the phone (you need internet just this once).
2. Tap **⋮** (top right) → **Add to Home screen** → **Install**.
3. Open the app from its new icon once. It now keeps a copy of itself on the phone.
4. Test: switch on Airplane mode and open the app. It should open normally.

## Using it

1. **Open report PDF**, or in Gmail / My Files tap **Share** on a PDF and choose **Job Report Sign**.
   The app adds the editable fields itself (or uses the ones already there if you made it fillable on your computer).
2. **Fill in** the time tables (tap a column; *Today* / *Now* buttons fill the date and time)
   and the two Job Performed columns. A line counter warns you if text won't fit on the printed page.
3. **Review**: see exactly how the finished PDF will look.
4. **Engineer signs** once, then hand the phone to the customer.
5. The customer **reviews** and **signs** once. Each signature is placed in its box on every page.
6. The finished PDF is **locked** (no editable fields left). Use **Share / Send** (email, WhatsApp, Drive…)
   or **Save to phone** (goes to Downloads).

The report in progress is saved on the phone automatically, so closing the app or a phone call won't lose it.
Changing anything after signing removes the signatures, so they always match the final content.
**Start new report** removes the current one from the app, so share or save it first.

## Updating the app

If you get a new version, upload the new files to the same GitHub repository (replacing the old ones).
The phone picks up the update the next time you open the app with internet; close and reopen it once.
