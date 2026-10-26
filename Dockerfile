FROM node:22.23.4-bookworm-slim

WORKDIR /app

COPY package.json package-lock.json ./
RUN npm ci

COPY theme ./theme

EXPOSE 9292

CMD ["npm", "run", "theme:dev", "--", "--host", "0.0.0.0", "--port", "9292"]
