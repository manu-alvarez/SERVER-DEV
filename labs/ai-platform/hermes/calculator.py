"""One pure deterministic tool for Hermes; no file, network, or shell calls."""
from decimal import Decimal, InvalidOperation, localcontext
import json
import re

NAME = "suite_calculate"
TOOLSET = "suite_math"
OPS = {"add", "subtract", "multiply", "divide"}
DECIMAL = re.compile(r"-?(?:0|[1-9][0-9]{0,11})(?:\.[0-9]{1,6})?")
SCHEMA = {"name": NAME, "description": "Calcula con precisión dos números decimales. Operaciones: add, subtract, multiply, divide.",
          "parameters": {"type": "object", "properties": {
              "operation": {"type": "string", "enum": sorted(OPS)},
              "a": {"type": "string", "maxLength": 20},
              "b": {"type": "string", "maxLength": 20}},
              "required": ["operation", "a", "b"], "additionalProperties": False}}


def valid(data):
    return (isinstance(data,dict) and set(data)=={"operation","a","b"} and
            isinstance(data["operation"],str) and data["operation"] in OPS and all(
            isinstance(data[k],str) and DECIMAL.fullmatch(data[k]) for k in ("a","b")))


def calculate(data, **_):
    if not valid(data):
        return json.dumps({"error":"Invalid operation or operands."})
    a,b=Decimal(data["a"]),Decimal(data["b"])
    mode=data["operation"]
    if mode=="divide" and not b:
        return json.dumps({"error":"Cannot divide by zero."})
    with localcontext() as ctx:
        ctx.prec=32
        try:
            n={"add":lambda:a+b,"subtract":lambda:a-b,"multiply":lambda:a*b,
               "divide":lambda:a/b}[mode]()
        except InvalidOperation:
            return json.dumps({"error":"Invalid decimal operation."})
    return json.dumps({"result":format(n,"f")})
