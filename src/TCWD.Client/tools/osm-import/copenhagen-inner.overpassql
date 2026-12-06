/* Inner Copenhagen for the city builder. Per-statement bbox + "out geom" so
   ways crossing the edge keep their full geometry (needed to close the coastline). */
[out:json][timeout:600][maxsize:1073741824];
(
  way[building](55.6600,12.5250,55.7060,12.6160);
  relation[building][type=multipolygon](55.6600,12.5250,55.7060,12.6160);
  way[highway~"^(motorway|trunk|primary|secondary|tertiary|unclassified|residential|living_street|motorway_link|trunk_link|primary_link|secondary_link|tertiary_link)$"](55.6600,12.5250,55.7060,12.6160);
  way[natural=water](55.6600,12.5250,55.7060,12.6160);
  relation[natural=water](55.6600,12.5250,55.7060,12.6160);
  way[natural=coastline](55.6600,12.5250,55.7060,12.6160);
  way[waterway~"^(riverbank|dock)$"](55.6600,12.5250,55.7060,12.6160);
  way[leisure~"^(park|garden|playground|pitch)$"](55.6600,12.5250,55.7060,12.6160);
  relation[leisure=park](55.6600,12.5250,55.7060,12.6160);
  way[landuse~"^(grass|cemetery|recreation_ground|forest|meadow|village_green)$"](55.6600,12.5250,55.7060,12.6160);
  node[railway~"^(station|halt)$"](55.6600,12.5250,55.7060,12.6160);
  relation[route~"^(subway|light_rail)$"](55.6600,12.5250,55.7060,12.6160);
  node[shop](55.6600,12.5250,55.7060,12.6160);
  node[office](55.6600,12.5250,55.7060,12.6160);
  node[amenity~"^(restaurant|cafe|bar|pub|fast_food|bank|pharmacy|school|kindergarten|university|college|hospital|clinic|doctors|dentist|library|cinema|theatre|townhall|courthouse|police|post_office)$"](55.6600,12.5250,55.7060,12.6160);
);
out geom;
