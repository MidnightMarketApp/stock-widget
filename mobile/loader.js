// Midnight Market for iPhone
// Paste this whole script into a new script in the Scriptable app and name it "Midnight Market".
// Each time it runs it downloads the latest version from GitHub, so it updates itself.
const SRC = "https://raw.githubusercontent.com/MidnightMarketApp/stock-widget/main/mobile/stock-widget.js";
const dir = module.filename.substring(0, module.filename.lastIndexOf("/"));
const fm = module.filename.includes("/Mobile Documents/") ? FileManager.iCloud() : FileManager.local();
const file = fm.joinPath(dir, "stock-widget-core.js");
try {
  const req = new Request(SRC + "?t=" + Date.now());
  req.timeoutInterval = 10;
  const code = await req.loadString();
  if (req.response.statusCode === 200 && code.includes("STOCK_WIDGET_MAIN")) fm.writeString(file, code);
} catch (e) { /* offline: use the copy saved last time */ }
if (!fm.fileExists(file)) throw new Error("Couldn't download Midnight Market. Check your internet connection and run it again.");
if (fm.isFileStoredIniCloud(file) && !fm.isFileDownloaded(file)) await fm.downloadFileFromiCloud(file);
const main = importModule("stock-widget-core");
await main();
