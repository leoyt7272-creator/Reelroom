# LEO AI STUDIO

A private, self-hostable AI filmmaking web app. Includes a Flow-inspired dark workspace, text-to-video, image-to-video, image upload, editable storyboard scene cards, generation status polling, and a browser-session generation library.

## What is functional now
- Private password gate (server-side; session cookie is HttpOnly and SameSite=Strict).
- Text-to-video and image-to-video job submission through the Fal queue API.
- Upload of PNG/JPG/WEBP reference images (15 MB limit).
- Queue status polling and completed-video preview/download link.
- Story script splitting into editable scene prompts; generate scenes individually.

## Setup
1. Install Node.js 18 or newer.
2. Copy `.env.example` to `.env`.
3. Set `STUDIO_PASSWORD` to a long, unique password.
4. Set `SESSION_SECRET` to a long random value.
5. Add your Fal API key as `FAL_KEY` from your Fal account.
6. Confirm the model endpoint names and input schema for your chosen Fal models, then set `FAL_TEXT_MODEL` and `FAL_IMAGE_MODEL` accordingly. The included defaults are examples; model slugs and supported options can change.
7. Run:

   ```bash
   npm install
   npm start
   ```

8. Open `http://localhost:3000` and unlock the studio.

## Deploy as a private website
Deploy this folder to a Node.js host such as Render, Railway, or a VPS. Configure the environment variables in the host dashboard; do not commit `.env` or expose `FAL_KEY` in browser code. Set `PUBLIC_BASE_URL` to the public HTTPS URL of the deployed app so uploaded image references can be sent to the video provider. Use persistent disk storage for `uploads/` if your host uses ephemeral filesystems. Put HTTPS in front of the app.

## Provider compatibility notes
The server currently uses Fal's queue API (`POST https://queue.fal.run/{model}` and the returned status/response URLs). The model endpoint must accept `prompt`, `aspect_ratio`, `duration`, `negative_prompt`, and for image-to-video `image_url`. Not every model accepts every field or returns the video under the same response key. If your selected model differs, adjust `falRequest`, the `input` object in `/api/generate`, and `getVideoUrl()` in `public/app.js` to match that model's published schema.

## Important limitations
- Video quality, duration, resolution, generation limits, and cost depend on the model and your provider plan.
- Character consistency is supported as a workflow through image references, but true persistent character identity depends on the selected model's capabilities. This starter does not train a custom character model.
- Voiceover, music generation, timeline editing, and multi-scene batch rendering are UI/product extensions for a later iteration; scene prompts can currently be generated individually.
- This app is private by password, but for public internet deployment you should additionally add HTTPS, rate limiting, backups, and ideally an identity-aware access layer.
