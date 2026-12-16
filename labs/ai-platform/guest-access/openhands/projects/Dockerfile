FROM openhands-private-tool-canary:1.69.0
COPY --chown=10001:10001 --chmod=0444 artifact.py tool_adapter.py service.py projects.py /central-projects/
USER 0:0
RUN chmod 0555 /central-projects
USER 10001:10001
ENTRYPOINT ["python","-B","/central-projects/service.py"]
