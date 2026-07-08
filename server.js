const express = require('express');
const { execSync } = require('child_process');
const fs = require('fs');
const path = require('path');
const https = require('https');
const http = require('http');

const app = express();
app.use(express.json());

const TMP = '/tmp/wtfreak';
if (!fs.existsSync(TMP)) fs.mkdirSync(TMP, { recursive: true });

function download(url, dest) {
  return new Promise((resolve, reject) => {
    const file = fs.createWriteStream(dest);
    const protocol = url.startsWith('https') ? https : http;
    protocol.get(url, res => {
      if (res.statusCode === 302 || res.statusCode === 301) {
        file.close();
        return download(res.headers.location, dest).then(resolve).catch(reject);
      }
      res.pipe(file);
      file.on('finish', () => file.close(resolve));
    }).on('error', err => {
      fs.unlink(dest, () => {});
      reject(err);
    });
  });
}

function cleanup(...files) {
  files.forEach(f => { try { fs.unlinkSync(f); } catch (e) {} });
}

// Health check
app.get('/', (req, res) => res.json({ status: 'WTFreak FFmpeg server running' }));

// Main stitch endpoint
// POST /stitch
// Body: {
//   intro_url: "https://...",      (dog intro clip)
//   reaction_url: "https://...",   (dog reaction clip)
//   story_text: "A man in Ohio...", (4 lines of story text)
//   title_text: "WTFreak #47",     (episode title)
//   music_url: "https://...",      (optional background music)
//   webhook_url: "https://..."     (Make.com webhook to send finished video back to)
// }

app.post('/stitch', async (req, res) => {
  const id = Date.now();
  const {
    intro_url,
    reaction_url,
    story_text,
    title_text = 'WTFreak Show',
    music_url,
    webhook_url
  } = req.body;

  if (!intro_url || !reaction_url || !story_text) {
    return res.status(400).json({ error: 'Missing required fields: intro_url, reaction_url, story_text' });
  }

  // Respond immediately — processing happens async
  res.json({ status: 'processing', id });

  const introFile   = path.join(TMP, `intro_${id}.mp4`);
  const reactFile   = path.join(TMP, `react_${id}.mp4`);
  const musicFile   = path.join(TMP, `music_${id}.mp3`);
  const storyCard   = path.join(TMP, `story_${id}.mp4`);
  const listFile    = path.join(TMP, `list_${id}.txt`);
  const outputFile  = path.join(TMP, `output_${id}.mp4`);

  try {
    // 1. Download clips
    console.log(`[${id}] Downloading clips...`);
    await download(intro_url, introFile);
    await download(reaction_url, reactFile);
    if (music_url) await download(music_url, musicFile);

    // 2. Generate story card (black bg + white text, 9:16, 8 seconds)
    console.log(`[${id}] Generating story card...`);
    const lines = story_text.split('\n').filter(l => l.trim());
    const drawtext = lines.map((line, i) => {
      const y = 600 + (i * 80);
      const safe = line.replace(/'/g, "\u2019").replace(/:/g, "\\:").replace(/,/g, "\\,");
      return `drawtext=text='${safe}':fontsize=38:fontcolor=white:x=(w-text_w)/2:y=${y}:line_spacing=10:borderw=2:bordercolor=black`;
    }).join(',');

    const titleDraw = `drawtext=text='${title_text.replace(/'/g, "\u2019")}':fontsize=28:fontcolor=#ff4444:x=(w-text_w)/2:y=480:borderw=2:bordercolor=black`;

    execSync(`ffmpeg -f lavfi -i color=c=black:size=1080x1920:rate=30 -vf "${titleDraw},${drawtext}" -t 8 -c:v libx264 -pix_fmt yuv420p -y ${storyCard}`, { stdio: 'pipe' });

    // 3. Scale intro and reaction to 1080x1920
    const introScaled  = path.join(TMP, `intro_scaled_${id}.mp4`);
    const reactScaled  = path.join(TMP, `react_scaled_${id}.mp4`);

    execSync(`ffmpeg -i ${introFile} -vf "scale=1080:1920:force_original_aspect_ratio=decrease,pad=1080:1920:(ow-iw)/2:(oh-ih)/2,setsar=1" -c:v libx264 -c:a aac -y ${introScaled}`, { stdio: 'pipe' });
    execSync(`ffmpeg -i ${reactFile} -vf "scale=1080:1920:force_original_aspect_ratio=decrease,pad=1080:1920:(ow-iw)/2:(oh-ih)/2,setsar=1" -c:v libx264 -c:a aac -y ${reactScaled}`, { stdio: 'pipe' });

    // 4. Concatenate: intro → story card → reaction
    fs.writeFileSync(listFile, `file '${introScaled}'\nfile '${storyCard}'\nfile '${reactScaled}'\n`);

    let concatOutput = path.join(TMP, `concat_${id}.mp4`);
    execSync(`ffmpeg -f concat -safe 0 -i ${listFile} -c:v libx264 -c:a aac -y ${concatOutput}`, { stdio: 'pipe' });

    // 5. Mix in background music (optional, ducked under voice)
    if (music_url && fs.existsSync(musicFile)) {
      console.log(`[${id}] Mixing music...`);
      execSync(`ffmpeg -i ${concatOutput} -i ${musicFile} -filter_complex "[1:a]volume=0.15[music];[0:a][music]amix=inputs=2:duration=first[aout]" -map 0:v -map "[aout]" -c:v copy -c:a aac -y ${outputFile}`, { stdio: 'pipe' });
    } else {
      fs.renameSync(concatOutput, outputFile);
    }

    // 6. Read output and encode as base64 to send back
    console.log(`[${id}] Done. Sending to webhook...`);
    const videoBuffer = fs.readFileSync(outputFile);
    const base64Video = videoBuffer.toString('base64');

    if (webhook_url) {
      const payload = JSON.stringify({
        id,
        status: 'complete',
        video_base64: base64Video,
        video_size_bytes: videoBuffer.length
      });

      const urlObj = new URL(webhook_url);
      const options = {
        hostname: urlObj.hostname,
        path: urlObj.pathname + urlObj.search,
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          'Content-Length': Buffer.byteLength(payload)
        }
      };

      const webhookReq = https.request(options);
      webhookReq.write(payload);
      webhookReq.end();
    }

    cleanup(introFile, reactFile, musicFile, storyCard, listFile, introScaled, reactScaled, outputFile);
    console.log(`[${id}] Cleanup done.`);

  } catch (err) {
    console.error(`[${id}] Error:`, err.message);
    cleanup(introFile, reactFile, musicFile, storyCard, listFile, outputFile);

    if (webhook_url) {
      const payload = JSON.stringify({ id, status: 'error', error: err.message });
      try {
        const urlObj = new URL(webhook_url);
        const req = https.request({ hostname: urlObj.hostname, path: urlObj.pathname, method: 'POST', headers: { 'Content-Type': 'application/json' } });
        req.write(payload);
        req.end();
      } catch (e) {}
    }
  }
});

const PORT = process.env.PORT || 3000;
app.listen(PORT, () => console.log(`WTFreak FFmpeg server running on port ${PORT}`));
