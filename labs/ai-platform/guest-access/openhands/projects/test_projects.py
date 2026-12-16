import tempfile
from pathlib import Path
import unittest
from artifact import generate
from projects import apply,decode


class ProjectTests(unittest.TestCase):
    def spec(self,title):
        return {"title":title,"description":"Demo sin red","items":["Guardar","Probar"]}

    def write(self,root,op,base,title):
        return apply(decode(dict(op=op,project="casa",base=base,spec=self.spec(title))),root,generate)

    def test_create_edit_and_integrity(self):
        with tempfile.TemporaryDirectory() as root:
            a=self.write(root,"create",0,"Versión 1")
            b=self.write(root,"edit",1,"Versión 2")
            self.assertEqual((a["revision"],b["revision"]),(1,2))
            self.assertIn("Versión 2",b["html"])
            self.assertIn("Versión 1",(Path(root)/"casa/rev-1/index.html").read_text())
            self.assertEqual(len(apply(decode({"op":"test","project":"casa"}),root,generate)["tests"]),4)
            self.assertNotIn("html",apply(decode({"op":"test","project":"casa"}),root,generate))
            with self.assertRaises(ValueError): self.write(root,"edit",1,"Overwrite")
            (Path(root)/"casa/rev-2/index.html").write_text("altered")
            with self.assertRaises(ValueError): apply(decode({"op":"test","project":"casa"}),root,generate)

    def test_path_or_source_rejected(self):
        for bad in [{"op":"show","project":"../test"},{"op":"create","project":"casa","base":0,"spec":dict(self.spec("x"),source="anything")}]:
            with self.assertRaises(ValueError): decode(bad)
