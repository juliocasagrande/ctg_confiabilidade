import sys
import unittest
from pathlib import Path
from unittest.mock import MagicMock

sys.path.insert(0, str(Path(__file__).resolve().parents[1] / "src"))

from connector_base import TagDefinition  # noqa: E402
from pi_catalog_classifier import classify_catalog, classify_pi_row  # noqa: E402
from pi_web_api_connector import PIWebAPIConfig, PIWebAPIConnector  # noqa: E402


class TestPICatalogClassifier(unittest.TestCase):
    def test_hydro_ug_and_substation_classification(self):
        row_ug = {
            "Name": "CHV_13.8 kV_UG1_POTENCIA ATIVA",
            "pointsource": "w-chv",
            "pointtype": "Float32",
            "engunits": "MW",
            "scan": 1,
            "archiving": 1,
            "compressing": 1,
            "excdev": 0.5,
            "compdev": 1.0,
            "excmax": 15,
        }
        tag = classify_pi_row(row_ug)
        self.assertEqual(tag.enterprise_id, "CTG_HYDRO")
        self.assertEqual(tag.plant_id, "CHV")
        self.assertEqual(tag.unit_id, "CHV_UG01")
        self.assertEqual(tag.equipment_type, "GENERATOR")
        self.assertEqual(tag.finops_tier, "TIER_1_REALTIME")
        self.assertTrue(tag.enabled)
        self.assertEqual(tag.sampling_interval_ms, 15000)

        row_vert = {
            "Name": "CN1_VERTEDOURO_CS-1_ABERTURA",
            "pointsource": "w-cn1",
            "pointtype": "Float32",
            "engunits": "m",
            "scan": 1,
            "archiving": 1,
            "compressing": 1,
            "excdev": 0.05,
            "compdev": 0.1,
            "excmax": 600,
        }
        vert_tag = classify_pi_row(row_vert)
        self.assertEqual(vert_tag.plant_id, "CN1")
        self.assertEqual(vert_tag.equipment_type, "SPILLWAY")
        self.assertEqual(vert_tag.finops_tier, "TIER_2_OPERATIONAL")

    def test_wind_and_hydrology_classification(self):
        wind_row = {
            "Name": "SDP AERO_SPE01_AEG001_VALORES_POTENCIA ATIVA",
            "pointsource": "w-sdp",
            "pointtype": "Float32",
            "engunits": "kW",
            "scan": 1,
            "archiving": 1,
            "compressing": 1,
            "excdev": 1.0,
            "compdev": 2.0,
            "excmax": 10,
        }
        wtag = classify_pi_row(wind_row)
        self.assertEqual(wtag.enterprise_id, "CTG_WIND")
        self.assertEqual(wtag.plant_id, "SDP")
        self.assertEqual(wtag.unit_id, "SDP_SPE01")
        self.assertEqual(wtag.equipment_id, "SDP_SPE01_AEG001")
        self.assertEqual(wtag.equipment_type, "WIND_TURBINE")
        self.assertEqual(wtag.finops_tier, "TIER_1_REALTIME")

        hydro_row = {
            "Name": "SB_AND.CHUVA.POSTOS6H",
            "pointsource": "i",
            "pointtype": "Float32",
            "engunits": "mm",
            "scan": 1,
            "archiving": 1,
            "compressing": 0,
            "excdev": 0,
            "compdev": 0,
            "excmax": 1440,
        }
        htag = classify_pi_row(hydro_row)
        self.assertEqual(htag.enterprise_id, "CTG_HYDROLOGY")
        self.assertEqual(htag.plant_id, "BACIAS")
        self.assertEqual(htag.source_system, "PI_RDBMS")
        self.assertEqual(htag.finops_tier, "TIER_3_BATCH")

    def test_finops_exclusions_and_diagnostics(self):
        rows = [
            {"Name": "CDT158", "pointsource": "R", "pointtype": "Float32", "scan": 1, "archiving": 1},
            {"Name": "RETIRED_PING_RETIRO2", "pointsource": "J", "pointtype": "Float32", "scan": 0, "archiving": 1},
            {
                "Name": "eeaa5a37-bcc4-426b-9d8d-df40be83907c",
                "pointsource": "PICampaign-InternalUse-1",
                "pointtype": "String",
                "scan": 1,
                "archiving": 1,
            },
            {"Name": "PICHV_PCT_Processor_Time", "pointsource": "#", "pointtype": "Float32", "scan": 1, "archiving": 1},
            {"Name": "PING_SW_CHV_CHV1", "pointsource": "J", "pointtype": "Float32", "scan": 1, "archiving": 1},
        ]
        tags, summary = classify_catalog(rows)
        self.assertEqual(summary["total_tags"], 5)
        self.assertEqual(summary["enabled_tags"], 0)
        self.assertEqual(tags[0].finops_tier, "EXCLUDED")
        self.assertEqual(tags[1].exclusion_reason, "RETIRED_SCAN_0")
        self.assertEqual(tags[2].finops_tier, "EXCLUDED")
        self.assertEqual(tags[3].finops_tier, "TIER_4_DIAGNOSTIC")
        self.assertEqual(tags[4].finops_tier, "TIER_4_DIAGNOSTIC")


class TestPIWebAPIConnector(unittest.TestCase):
    def test_batch_read_with_deadband_and_digital_state(self):
        cfg = PIWebAPIConfig(base_url="https://pi.local/piwebapi", data_server="PISRV01")
        connector = PIWebAPIConnector(cfg)

        batch_resp = MagicMock()
        batch_resp.json.return_value = {
            "p0": {"Status": 200, "Content": {"WebId": "WID_1"}},
            "p1": {"Status": 200, "Content": {"WebId": "WID_2"}},
        }
        stream_resp = MagicMock()
        stream_resp.json.return_value = {
            "Items": [
                {
                    "WebId": "WID_1",
                    "Value": {"Timestamp": "2026-11-13T12:00:00Z", "Value": 100.5, "Good": True},
                },
                {
                    "WebId": "WID_2",
                    "Value": {
                        "Timestamp": "2026-11-13T12:00:00Z",
                        "Value": {"Name": "FECHADO", "Value": 1},
                        "Good": True,
                    },
                },
            ]
        }

        connector.session.post = MagicMock(return_value=batch_resp)
        connector.session.get = MagicMock(return_value=stream_resp)

        tags = [
            TagDefinition(
                tag_id="CHV_UG1_MW",
                equipment_id="CHV_UG01_GEN",
                source_system="PI_WEB_API",
                source_node_id="pi://w-chv/CHV_13.8 kV_UG1_MW",
                tag_type="ANALOG",
                engineering_unit="MW",
                sampling_interval_ms=1000,
                deadband_value=1.0,
                lower_limit=None,
                upper_limit=None,
                alarm_low=None,
                alarm_high=None,
                config_version=1,
                plant_id="CHV",
            ),
            TagDefinition(
                tag_id="CHV_UG1_DJ",
                equipment_id="CHV_UG01_GEN",
                source_system="PI_WEB_API",
                source_node_id="pi://w-chv/CHV_13.8 kV_UG1_DJ",
                tag_type="DIGITAL",
                engineering_unit="BOOL",
                sampling_interval_ms=1000,
                deadband_value=0.0,
                lower_limit=None,
                upper_limit=None,
                alarm_low=None,
                alarm_high=None,
                config_version=1,
                plant_id="CHV",
            ),
        ]

        events = connector.read_batch(tags)
        self.assertEqual(len(events), 2)
        self.assertEqual(events[0].value, 100.5)
        self.assertEqual(events[0].plant_id, "CHV")
        self.assertEqual(events[0].quality_code, 192)
        self.assertEqual(events[1].value, 1.0)

        # Verifica filtragem change-on-value + deadband
        self.assertFalse(PIWebAPIConnector.should_publish_value("DIGITAL", 1.0, 1.0, 0.0))
        self.assertTrue(PIWebAPIConnector.should_publish_value("DIGITAL", 0.0, 1.0, 0.0))
        self.assertFalse(PIWebAPIConnector.should_publish_value("ANALOG", 101.2, 100.5, 1.0))
        self.assertTrue(PIWebAPIConnector.should_publish_value("ANALOG", 101.6, 100.5, 1.0))
        self.assertFalse(PIWebAPIConnector.should_publish_value("ANALOG", 50.0, 50.0, 0.0))


if __name__ == "__main__":
    unittest.main()
