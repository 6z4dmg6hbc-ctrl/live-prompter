import { handlePrep } from "../../lib/server/handlers.js";

export default async function handler(request) {
  return handlePrep(request);
}
