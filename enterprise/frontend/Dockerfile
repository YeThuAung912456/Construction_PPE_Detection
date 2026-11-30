FROM node:22-alpine
WORKDIR /app
ENV NEXT_TELEMETRY_DISABLED=1
COPY package*.json ./
RUN npm ci --no-audit --no-fund
COPY next.config.mjs ./
COPY app ./app
RUN npm run build
USER node
CMD ["npm", "start", "--", "--hostname", "0.0.0.0"]
