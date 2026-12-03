"""Read-only guard for Meta's hosted Ads MCP server (https://mcp.facebook.com/ads), WP7.

Register the server as an MCP capability with config {"url": "https://mcp.facebook.com/ads", "guard":
"meta_ads"}. Then:
- discovery marks the tools below as read-only (still disabled until an admin turns them on) and every
  other tool as not read-only;
- every call is refused unless its tool is on READ_TOOLS, even if an admin enabled it and marked it
  read-only by mistake. A tool Meta adds later stays refused until it is reviewed and added here.

READ_TOOLS comes from Meta's tool reference (developers.facebook.com, Ads MCP server: reporting, ad
creation and management, catalog, signals and datasets), checked 2026-12-01. Tools there that create,
update, delete, activate, boost, upload or connect anything are left out.
"""
import re

from capabilities import guards
from capabilities.gateway import CapabilityError

NAME = "meta_ads"

READ_TOOLS = frozenset({
    # Reporting
    "ads_get_ad_entities", "ads_get_opportunity_score", "ads_insights_advertiser_context",
    "ads_insights_anomaly_signal", "ads_insights_auction_ranking_benchmarks", "ads_insights_industry_benchmark",
    "ads_insights_performance_trend",
    # Accounts, pages, creatives, audiences (reading)
    "ads_get_ad_accounts", "ads_get_ad_account_pages", "ads_get_pages_for_business", "ads_get_user_pages",
    "ads_get_field_context", "ads_get_creatives", "ads_get_creative_ads", "ads_get_ad_images", "ads_get_ad_videos",
    "ads_get_ad_preview", "ads_library_search", "ads_get_ig_accounts", "ads_get_ig_media",
    "ads_get_ad_account_custom_audiences", "ads_get_custom_audience", "ads_get_custom_audience_adsets",
    # Catalog (reading)
    "ads_catalog_list_catalogs", "ads_catalog_list_dpa_eligible_catalogs", "ads_catalog_get_diagnostics",
    "ads_catalog_get_dynamic_ads_health", "ads_catalog_get_data_sources", "ads_catalog_list_products",
    "ads_catalog_get_suggested_filter", "ads_catalog_list_product_sets", "ads_catalog_list_guidance",
    "ads_catalog_list_product_feeds", "ads_catalog_get_product_feed_upload_sessions", "ads_catalog_get_feed_rules",
    "ads_catalog_event_source_get", "ads_catalog_event_source_get_catalogs", "ads_catalog_event_source_get_health",
    "ads_catalog_event_source_get_recommendations", "ads_catalog_list_video_template_assets",
    "ads_catalog_list_video_templates",
    # Signals and datasets (reading)
    "ads_get_datasets", "ads_get_dataset_details", "ads_get_dataset_stats", "ads_get_dataset_quality",
    "ads_pixel_event_read", "ads_pixel_parameter_read", "ads_get_customconversions",
})

# Belt and braces: a name with one of these words is never read-only, even if it is added above by mistake
WRITE_WORDS = re.compile(r"(^|_)(create|update|delete|activate|pause|boost|connect|disconnect|set|remove|"
                         r"add|send|publish|duplicate|archive)(_|$)")


def is_read_tool(name: str) -> bool:
    return name in READ_TOOLS and not WRITE_WORDS.search(name)


def guard(capability, op, args: dict) -> None:
    if not is_read_tool(op.operation):
        raise CapabilityError("not_read_only", f"{capability.key}.{op.operation}: not a Meta read tool")


guards.register(NAME, guard, classify=is_read_tool)
