import unittest
from seed_models import catalog

class CatalogTests(unittest.TestCase):
    def test_isolated_and_unique(self):
        forms = catalog()
        self.assertEqual(len({f["id"] for f in forms}), 3)
        for f in forms:
            self.assertEqual(f["base_model_id"], "vps-qwen")
            self.assertEqual(f["access_grants"], [])
            self.assertEqual(f["meta"]["toolIds"], [])
            self.assertTrue(f["params"]["system"])
