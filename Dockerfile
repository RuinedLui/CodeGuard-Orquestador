FROM node:22-bookworm-slim AS build
WORKDIR /app
COPY package.json package-lock.json tsconfig.json ./
COPY web/package.json web/package-lock.json ./web/
RUN npm ci && npm --prefix web ci
COPY src/ ./src/
COPY tests/ ./tests/
COPY web/ ./web/
RUN npm run build && npm run web:build

FROM python:3.13-slim-bookworm
WORKDIR /app
RUN apt-get update && apt-get install -y --no-install-recommends libstdc++6 \
    && rm -rf /var/lib/apt/lists/*
COPY --from=build /usr/local/bin/node /usr/local/bin/node
COPY requirements.txt ./
RUN pip install --no-cache-dir -r requirements.txt
COPY fastapi_app.py web_auth.py package.json ./
COPY --from=build /app/dist/src/ ./dist/src/
COPY --from=build /app/web/dist/ ./web/dist/
COPY agents/ ./agents/
COPY contracts/ ./contracts/
COPY examples/demo-project/ ./examples/demo-project/
RUN mkdir -p reports && chown -R 65532:65532 examples reports
ENV CODEGUARD_WEB_HOST=0.0.0.0 PORT=10000 PYTHONUNBUFFERED=1
USER 65532:65532
EXPOSE 10000
CMD ["python", "fastapi_app.py"]
