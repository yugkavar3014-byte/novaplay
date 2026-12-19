// Local / container entry point. On Vercel, api/index.js is used instead.
import { app } from './app.js';
import { config } from './src/config.js';

app.listen(config.port, () => console.log(`NovaPlay running on http://localhost:${config.port} (blocked: ${config.blockedCountries.join(',') || 'none'})`));
