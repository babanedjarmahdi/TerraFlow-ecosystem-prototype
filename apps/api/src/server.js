// TerraFlow Gallery — Express server (Central Gallery + Branch Sync).
// Entry point: the entire Express app is assembled in ./app.js; this file only
// boots the HTTP listener and runs startup housekeeping.

const { PORT, PHOTO_ROOT, getGalleryPublicUrl } = require('./config');
const { app } = require('./app');
const { setImgConcurrency } = require('./images');
const { prewarmCache } = require('./routes/admin');
const { purgeExpiredTrash } = require('./store/trash');
const { getProperties } = require('./store/properties');

// A modest encode budget keeps on-demand variant generation snappy while the
// slideshow flips through photos.
setImgConcurrency(6);

const properties = getProperties();

app.listen(PORT, '0.0.0.0', () => {
  const nets = require('os').networkInterfaces();
  let lanIP = 'localhost';
  for (const name of Object.keys(nets)) {
    for (const net of nets[name]) {
      if (net.family === 'IPv4' && !net.internal) { lanIP = net.address; break; }
    }
  }
  console.log('');
  console.log('  ╔══════════════════════════════════════════╗');
  console.log('  ║   TerraFlow Gallery                     ║');
  console.log('  ╚══════════════════════════════════════════╝');
  console.log('');
  console.log(`  Local:   http://localhost:${PORT}  (passcode protected)`);
  console.log(`  LAN:     http://${lanIP}:${PORT}`);
  console.log('');
  console.log('  Passcode: file data/auth.json  (edit or use change-passcode.cmd)');
  console.log('');
  console.log(`  Public:   ${getGalleryPublicUrl()}`);
  console.log('');
  console.log(`  Properties: ${properties.length}`);
  console.log(`  Photo root: ${PHOTO_ROOT}`);
  console.log('');
  setTimeout(() => {
    try { prewarmCache(); } catch (e) { console.error('[CACHE] pre-warm error:', e.message); }
  }, 2500);
  try { purgeExpiredTrash(); } catch (e) { console.error('[TRASH] boot purge error:', e.message); }
});