ARG BASE=hacktheburgh-base:local
FROM ${BASE}
USER root

# Agent dependencies go into /agent/vendor (not system site-packages) so the judged projects keep the base image's
# package versions. The build has network access; runs don't, so everything is installed here.
COPY requirements-agent.txt /agent/requirements-agent.txt
RUN pip install --no-cache-dir --target /agent/vendor -r /agent/requirements-agent.txt \
    && (python -m compileall -q /agent/vendor || true)

COPY . /agent
RUN python -m compileall -q /agent/agent_core \
    && chmod 755 /agent/agent \
    && chown -R agent:agent /agent
USER agent
WORKDIR /agent
