FROM python:3.12-slim
RUN apt-get update && apt-get install -y --no-install-recommends git \
    && rm -rf /var/lib/apt/lists/* \
    && useradd --create-home agent
WORKDIR /opt/groundwork
COPY requirements-agent.txt requirements-dev.txt ./
RUN pip install --no-cache-dir -r requirements-agent.txt -r requirements-dev.txt
COPY agent ./agent
COPY agent_core ./agent_core
RUN chmod 755 agent && mkdir -p /workspace /state && chown agent:agent /workspace /state
USER agent
ENV WORKSPACE=/workspace STATE_DIR=/state
ENTRYPOINT ["python", "/opt/groundwork/agent"]
