# Runtime image from a binary built outside Docker's build cache (ikiiibox root disk is too small for it).
FROM debian:bookworm-slim
RUN apt-get update && apt-get install -y --no-install-recommends ca-certificates curl \
    && rm -rf /var/lib/apt/lists/* \
    && useradd --uid 10001 app && mkdir -p /media && chown app /media
COPY shuttlecircle /usr/local/bin/shuttlecircle
USER app
EXPOSE 8080
CMD ["shuttlecircle"]
