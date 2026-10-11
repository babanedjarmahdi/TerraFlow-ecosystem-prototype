// TerraFlow Gallery — minimal multipart/form-data parser.
// Self-contained so we don't pull in multer/busboy. Reads the raw streaming
// body, walks the parts and extracts the file fields.
// Returns { files: [ { field, filename, buffer, mime } ], fields: {} }

const { MAX_UPLOAD_BYTES } = require('./config');

function parseMultipart(req, maxBytes = MAX_UPLOAD_BYTES) {
  return new Promise((resolve, reject) => {
    const ctype = req.headers['content-type'] || '';
    const m = /boundary=(?:"([^"]+)"|([^;]+))/i.exec(ctype);
    if (!m || !ctype.includes('multipart/form-data')) {
      return reject(new Error('not multipart/form-data'));
    }
    const boundary = '--' + (m[1] || m[2]);
    let size = 0;
    const chunks = [];
    req.on('data', (c) => {
      size += c.length;
      if (size > maxBytes) {
        reject(new Error('upload too large'));
        req.removeAllListeners('data');
        req.removeAllListeners('end');
        req.destroy();
        return;
      }
      chunks.push(c);
    });
    req.on('error', (e) => reject(e));
    req.on('end', () => {
      try {
        // latin1 preserves every byte 1:1 so binary bodies survive the split.
        const body = Buffer.concat(chunks).toString('latin1');
        const pieces = body.split(boundary);
        const files = [];
        const fields = {};
        for (let i = 1; i < pieces.length - 1; i++) { // skip preamble (0) + terminator (last)
          const piece = pieces[i];
          const headerEnd = piece.indexOf('\r\n\r\n');
          if (headerEnd === -1) continue;
          const headerBlock = piece.slice(0, headerEnd);
          const nameM = /name="([^"]*)"/i.exec(headerBlock);
          if (!nameM) continue;
          const fileM = /filename="([^"]*)"/i.exec(headerBlock);
          // Body is everything after the header separator; trim one trailing CRLF
          // (that CRLF is the delimiter separating this part from the next boundary).
          let dataStr = piece.slice(headerEnd + 4);
          dataStr = dataStr.replace(/\r\n$/, '');
          const dataB = Buffer.from(dataStr, 'latin1');
          if (fileM) {
            let filename = fileM[1].replace(/\\/g, '/').split('/').pop();
            if (filename === 'blob' || filename === '') filename = '';
            const mimeRaw = /content-type:\s*([^\r\n]+)/i.exec(headerBlock);
            files.push({
              field: nameM[1],
              filename,
              mime: mimeRaw ? mimeRaw[1].trim() : 'application/octet-stream',
              buffer: dataB,
            });
          } else {
            fields[nameM[1]] = dataStr;
          }
        }
        resolve({ files, fields });
      } catch (e) {
        reject(e);
      }
    });
    req.resume();
  });
}

module.exports = { parseMultipart };