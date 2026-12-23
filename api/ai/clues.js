import { handleClues } from "../../lib/server/handlers.js";

export default async function handler(request) {
  return handleClues(request);
}
