// =====================================================================
//  JOB REPORT SIGN – SETTINGS
//  Change the values below to adjust how the app works.
//
//  HOW TO EDIT (on GitHub):
//   1. Open this file in your repository and click the pencil icon (Edit).
//   2. Change ONLY the values after the colons. Keep the quote marks "..."
//      around text, and keep the comma at the end of each line.
//   3. Click "Commit changes". Wait 1–2 minutes.
//   4. Open the app on your phone while online. It picks up the new settings.
//
//  If you make a typing mistake, the app keeps working with its built-in
//  settings and shows a yellow warning on the home screen telling you
//  which line to fix.
// =====================================================================

window.APP_SETTINGS = {

  // ---------------- Customer review & signing ----------------

  // Text shown to the customer above the report before they sign.
  customerStatement: "Hand the phone to the customer. Please check the report below. By signing, the customer endorses the contents and confirms that the above mentioned work has been completed.",

  // Text on the button the customer taps to sign.
  signButtonText: "Customer: sign for acceptance",


  // ---------------- Date & time buttons ----------------

  // Format the "Today" button types. Choose one of:
  //   "MM/DD/YY"   "MM/DD/YYYY"   "DD/MM/YY"   "DD/MM/YYYY"   "YYYY-MM-DD"
  dateFormat: "MM/DD/YY",

  // Format the "Now" button types. Choose "24h" (14:30) or "12h" (2:30 PM).
  timeFormat: "24h",

  // Show the "Today" / "Now" buttons next to the time boxes: true or false.
  showTodayNowButtons: true,


  // ---------------- Text size on the printed report ----------------

  // Size of the text in the time boxes (6 to 12). The boxes are small: 9 fits best.
  timeBoxTextSize: 9,

  // Size of the text in the Job Performed columns (7 to 14).
  // Smaller text = more lines fit.
  jobPerformedTextSize: 10,


  // ---------------- Required fields ----------------
  // The app won't let you go to the customer review until these are filled in.

  // At least one visit must have a Date: true or false.
  requireAtLeastOneDate: false,

  // For every visit column you've started filling in, these boxes must also be filled.
  // Leave the brackets empty [] for none. Choose from:
  //   "Date", "DepartureTime", "ArrivalTime", "WorkBegins", "BreakTime", "WorkEnd", "Return"
  // Example:  requiredTimeBoxes: ["Date", "ArrivalTime", "WorkEnd"],
  requiredTimeBoxes: [],

  // Job Performed must have some text: true or false.
  requireJobPerformed: false,


  // ---------------- Extra pages (photos / PDFs) ----------------

  // How many photos to put on each extra page: 1, 2 or 4.
  photosPerPage: 1,

  // Photo quality (0.5 to 0.95). Lower = smaller file to email.
  photoQuality: 0.8,


  // ---------------- Finished file ----------------

  // Name of the signed PDF (".pdf" is added for you).
  //   {job}  = job number from the report (or the original file name)
  //   {date} = date signed, like 2026-12-03
  fileName: "Job_{job}_signed",

};
