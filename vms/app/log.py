import json
import logging
from typing import override


class JsonFormatter(logging.Formatter):
    @override
    def format(self, record: logging.LogRecord) -> str:
        log_data: dict[str, object] = {}
        log_data["level"] = record.levelname
        log_data["msg"] = record.getMessage()
        log_data["logger"] = record.name
        if record.exc_info:
            log_data["err"] = self.formatException(record.exc_info)
        return json.dumps(log_data)
