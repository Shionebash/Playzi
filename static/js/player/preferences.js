import { api } from "../api.js";

export function playbackPreferences(channelId, manual) {
  return api.post("/api/content/playback", { channelId, manual });
}
