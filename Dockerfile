FROM node:20-slim

# git + gh + ssh + procps (for kill) + ca-certificates
RUN apt-get update && apt-get install -y --no-install-recommends \
    git openssh-client ca-certificates curl procps \
 && curl -fsSL https://cli.github.com/packages/githubcli-archive-keyring.gpg | dd of=/usr/share/keyrings/githubcli-archive-keyring.gpg \
 && chmod go+r /usr/share/keyrings/githubcli-archive-keyring.gpg \
 && echo "deb [arch=$(dpkg --print-architecture) signed-by=/usr/share/keyrings/githubcli-archive-keyring.gpg] https://cli.github.com/packages stable main" | tee /etc/apt/sources.list.d/github-cli.list > /dev/null \
 && apt-get update && apt-get install -y gh \
 && rm -rf /var/lib/apt/lists/*

WORKDIR /app
COPY package.json package-lock.json* ./
RUN npm install --production 2>/dev/null || npm install --omit=dev 2>/dev/null || true
COPY . .

# default to loopback inside container is useless — bind 0.0.0.0 via env
ENV DEVFLOW_HOST=0.0.0.0
ENV DEVFLOW_PORT=4747
ENV XDG_CONFIG_HOME=/root/.config
ENV XDG_CACHE_HOME=/root/.cache

EXPOSE 4747

# healthcheck uses same endpoint added in B
HEALTHCHECK --interval=30s --timeout=3s --retries=3 CMD node -e "fetch('http://127.0.0.1:4747/api/health').then(r=>{if(!r.ok)process.exit(1)}).catch(()=>process.exit(1))" || curl -f http://127.0.0.1:4747/api/health || exit 1

CMD ["node", "bin/devflow", "serve", "--host", "0.0.0.0", "--port", "4747"]
