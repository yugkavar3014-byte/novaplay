FROM node:22-slim
WORKDIR /app
COPY package*.json ./
RUN npm ci --omit=dev
COPY . .
ENV NODE_ENV=production PORT=3000 REQUIRE_GEO=true
# Set DATABASE_URL (PostgreSQL) at run time.
EXPOSE 3000
CMD ["node", "--no-warnings", "server.js"]
