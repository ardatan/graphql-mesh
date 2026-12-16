# S/4HANA-like OData mock for e2e (upstream: https://github.com/rseufert/mock-sap).
# No published registry image; build locally or let the test pull python:3.12-slim
# and pip-install mock-sap at container start.
FROM python:3.12-slim
RUN pip install --no-cache-dir mock-sap==0.23.0
EXPOSE 8000
ENTRYPOINT ["mock-sap", "--host", "0.0.0.0", "--port", "8000"]
