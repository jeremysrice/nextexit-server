import { loadConfig, connectDB } from './config/db.js';
import app from './app.js';

const { port: PORT } = loadConfig();
connectDB();

app.listen(PORT, () => {
  console.log(`Server running at http://localhost:${PORT}`);
});
