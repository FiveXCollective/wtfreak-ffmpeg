# WTFreak FFmpeg Server

Automated video assembly server for WTFreak Show. Stitches together:
- Dog intro clip (Kling Avatar)
- Story card (text on black background)
- Dog reaction clip (Kling Avatar)
- Background music (optional)

## Deploy to Render.com (free)

1. Push this repo to GitHub
2. Go to render.com → New → Web Service
3. Connect your GitHub repo
4. Render auto-detects render.yaml and deploys
5. Copy your Render URL (e.g. https://wtfreak-ffmpeg.onrender.com)

## API

### GET /
Health check. Returns `{ status: "WTFreak FFmpeg server running" }`

### POST /stitch
Assembles the final episode video.

**Request body:**
```json
{
  "intro_url": "https://...",
  "reaction_url": "https://...",
  "story_text": "Line 1\nLine 2\nLine 3\nLine 4",
  "title_text": "WTFreak #47",
  "music_url": "https://...",
  "webhook_url": "https://hook.make.com/your-webhook"
}
```

**Response (immediate):**
```json
{ "status": "processing", "id": 1234567890 }
```

**Webhook callback (when done):**
```json
{
  "id": 1234567890,
  "status": "complete",
  "video_base64": "..."
}
```

## Make.com integration

1. Add HTTP module → POST to `https://your-render-url.onrender.com/stitch`
2. Pass the JSON body with your video URLs and story text
3. Add a Webhook module to receive the finished video callback
4. Upload the base64 video to Google Drive or directly to Metricool

## Notes

- Free Render plan spins down after 15 min inactivity — first request may take 30-60 seconds to wake up
- Videos are processed in /tmp and cleaned up after each job
- Story text supports up to 6 lines, one per \n
