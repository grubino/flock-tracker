/** The database agent is off unless the server (AGENT_ENABLED) and this build both turn it on. */
export const AGENT_ENABLED = import.meta.env.VITE_AGENT_ENABLED === 'true';

/** Receipt uploading is off unless the server (RECEIPT_UPLOADS_ENABLED) and this build turn it on. */
export const RECEIPT_UPLOADS_ENABLED = import.meta.env.VITE_RECEIPT_UPLOADS_ENABLED === 'true';

/** The admin's page for sending expenses to Wave. The server needs WAVE_ENABLED too. */
export const WAVE_ENABLED = import.meta.env.VITE_WAVE_ENABLED === 'true';
