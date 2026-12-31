"""Fetch curated OpenStreetMap (ODbL 1.0) hiking relations & mountain trails
covering all 34 provincial-level regions of China (33 regions via OSM + Hong Kong via AFCD),
enrich every track with AWS Terrarium 30m DEM elevations, write GPX/KML/catalog files,
and publish directly into PostgreSQL/PostGIS with full Country -> Admin Region -> City taxonomy.

License: OpenStreetMap data © OpenStreetMap contributors, ODbL 1.0
(https://www.openstreetmap.org/copyright).
"""
import json
import math
import sys
import time
import urllib.parse
import urllib.request
from hashlib import sha256
from pathlib import Path
from xml.sax.saxutils import escape

import psycopg
from psycopg.rows import dict_row
from psycopg.types.json import Jsonb

ROOT = Path(__file__).resolve().parents[1]
if str(ROOT) not in sys.path:
    sys.path.insert(0, str(ROOT))

from backend.config import DATA, DATABASE_URL, put_object
from backend.import_catalog import migrate
from tools.dem_utils import ELEVATION_SOURCE, enrich_segments_with_dem, haversine_m
from tools.osm_routes_catalog import EXTRA_CHINA_OSM_ROUTES, GLOBAL_OSM_ROUTES

OSM_CREDIT = "© OpenStreetMap 贡献者，依据 ODbL 1.0 协议开放共享（https://www.openstreetmap.org/copyright）。"
OSM_TRACE_CREDIT = "© OpenStreetMap 公开 GPS 轨迹贡献者（https://www.openstreetmap.org/traces，ODbL 1.0）。"
OVERPASS_URLS = [
    "https://overpass-api.de/api/interpreter",
    "https://overpass.kumi.systems/api/interpreter",
]

# 48 genuine OpenStreetMap trails covering ALL 33 regions outside Hong Kong
# (combined with 157 HK AFCD trails -> 34 / 34 complete coverage of Greater China)
CURATED_OSM_ROUTES = [
    # ==================== 4 大直辖市 ====================
    {
        "public_id": "xiangshan-yangtai",
        "osm_relation": 16205150,
        "country_code": "CN", "country": "中国", "admin_region": "北京", "city": "海淀",
        "name": "北京西山 · 经典三峰穿越线",
        "start": "大觉寺 / 西山麓", "end": "阳台山 / 妙峰山方向",
        "difficulty": "hard", "grade": "困难", "featured": True,
        "tags": ["西山古道", "拉练经典", "秋色", "OSM 实测轨迹"],
        "desc": "北京户外最具代表性的西山三峰耐力穿越线（OpenStreetMap 开源轨迹），沿古香道与林间山脊大爬升起伏，四季风貌分明。",
        "highlights": ["全程累计爬升可观，出发前请合理规划饮水与能量补给", "秋季黄栌红叶期周末人流集中，建议尽早进山", "轨迹源自 OpenStreetMap（ODbL），海拔由 30m DEM 估算"],
    },
    {
        "public_id": "bj-badaling",
        "osm_relation": 17213433,
        "country_code": "CN", "country": "中国", "admin_region": "北京", "city": "延庆",
        "name": "北京八达岭长城 · 经典徒步段",
        "start": "关城入口", "end": "北八楼好汉坡方向",
        "difficulty": "moderate", "grade": "适中", "featured": False,
        "tags": ["长城", "历史人文", "经典地标", "OSM 实测轨迹"],
        "desc": "沿军都山关沟古道蜿蜒起伏的八达岭长城开放段轨迹，石阶陡缓交替，视野开阔，适合半日文化与体能兼顾的山地漫步。",
        "highlights": ["北段石阶坡度较陡，雨雪天气务必穿防滑徒步鞋", "建议错峰早间入园，避开正午暴晒与游人高峰"],
    },
    {
        "public_id": "tj-panshan",
        "osm_bbox_ways": [40.075, 117.245, 40.115, 117.300],
        "country_code": "CN", "country": "中国", "admin_region": "天津", "city": "蓟州",
        "name": "天津盘山 · 京东第一山登山步道",
        "start": "盘山山门", "end": "挂月峰方向",
        "difficulty": "moderate", "grade": "适中", "featured": True,
        "tags": ["奇松怪石", "古寺山径", "周末徒步", "OSM 实测轨迹"],
        "desc": "位于天津蓟州的盘山经典登山步道（整理自 OpenStreetMap 山径路网），串联入胜、天成寺、万松寺与云罩寺，以松、石、水三胜闻名。",
        "highlights": ["石阶连绵拾级而上，建议携带登山杖保护膝盖", "春秋红叶与山花期风景极佳，下山可酌情结合景区交通"],
    },
    {
        "public_id": "sh-suzhou-creek",
        "osm_relation": 12232386,
        "country_code": "CN", "country": "中国", "admin_region": "上海", "city": "长宁",
        "name": "上海长宁苏州河 · 滨水绿道步道",
        "start": "长宁外环林带", "end": "华政滨河步道方向",
        "difficulty": "easy", "grade": "轻松", "featured": True,
        "tags": ["城市绿道", "滨水漫步", "历史建筑", "OSM 实测轨迹"],
        "desc": "上海最受欢迎的城市滨水漫步与跑走绿道之一，沿苏州河蜿蜒向东串联生态林带、亲水平台与百年校园建筑群。",
        "highlights": ["全程平缓铺装，非常适合晨跑、亲子漫步与夜行", "沿线地铁接驳便利，可随时灵活分段起止"],
    },
    {
        "public_id": "cq-sanxia-zhidian",
        "osm_relation": 17841828,
        "country_code": "CN", "country": "中国", "admin_region": "重庆", "city": "奉节",
        "name": "重庆奉节 · 三峡之巅徒步道",
        "start": "白帝城 / 坳口方向", "end": "三峡之巅观景台",
        "difficulty": "moderate", "grade": "适中", "featured": True,
        "tags": ["瞿塘峡", "悬崖栈道", "江景绝壁", "OSM 实测轨迹"],
        "desc": "凌空俯瞰长江瞿塘峡与夔门的绝壁徒步道，沿古栈道与山脊一路攀升至三峡最高观景点，江山气势磅礴。",
        "highlights": ["沿线多悬崖观景台，俯瞰夔门江水层次极为震撼", "夏季峡谷日照强，务必备足电解质水并做好防晒"],
    },
    {
        "public_id": "cq-huangge-trail",
        "osm_relation": 20300882,
        "country_code": "CN", "country": "中国", "admin_region": "重庆", "city": "南岸",
        "name": "重庆南山 · 黄葛古道山城步道",
        "start": "海棠溪 / 上新街", "end": "黄桷垭老街",
        "difficulty": "easy", "grade": "轻松", "featured": False,
        "tags": ["古驿道", "黄葛树荫", "山城人文", "OSM 实测轨迹"],
        "desc": "拥有八百余年历史的川黔古商道，石板路在参天黄葛树荫下盘旋上山，终点直通黄桷垭老街与南山观景视野。",
        "highlights": ["古树成荫，即使在盛夏也颇为凉爽", "可串联老君洞或一棵树观景台看山城夜景"],
    },

    # ==================== 港澳台（香港已有 157 条 AFCD 官方步道） ====================
    {
        "public_id": "mo-coloane-trail",
        "osm_relation": 7060545,
        "country_code": "CN", "country": "中国", "admin_region": "澳门", "city": "路环",
        "name": "澳门路环步行径 · 环山林荫线",
        "start": "路环高顶马路", "end": "叠石塘山环线",
        "difficulty": "easy", "grade": "轻松", "featured": True,
        "tags": ["离岛山径", "海景环线", "亲子友好", "OSM 实测轨迹"],
        "desc": "澳门最经典的环山远足径，环绕路环最高峰叠石塘山，林荫密布，沿途可远眺黑沙海湾、横琴水道与离岛风貌。",
        "highlights": ["全线坡度温和、路标清晰，半天即可轻松走完", "步行结束后可顺道前往路环市区或黑沙海滩休整"],
    },
    {
        "public_id": "mo-hacsa-coast",
        "osm_relation": 7060809,
        "country_code": "CN", "country": "中国", "admin_region": "澳门", "city": "路环",
        "name": "澳门黑沙龙爪角海岸径",
        "start": "黑沙海滩南侧", "end": "龙爪角海蚀奇石",
        "difficulty": "easy", "grade": "轻松", "featured": False,
        "tags": ["海岸步道", "海蚀地貌", "日落观海", "OSM 实测轨迹"],
        "desc": "紧贴路环南部花岗岩海岸线修筑的景观海岸径，串联海蚀礁石、听海亭与海湾观景点，傍晚光影极佳。",
        "highlights": ["全程临海视野开阔，适合轻装漫步与风光摄影", "大风浪天气请勿翻越护栏靠近湿滑礁石"],
    },
    {
        "public_id": "tw-yangmingshan",
        "osm_relation": 7452043,
        "country_code": "CN", "country": "中国", "admin_region": "台湾", "city": "台北",
        "name": "台湾阳明山 · 东西大纵走经典线",
        "start": "风柜嘴", "end": "清天宫",
        "difficulty": "hard", "grade": "困难", "featured": True,
        "tags": ["火山群峰", "高山草原", "十连峰", "OSM 实测轨迹"],
        "desc": "台北最具指标性的单日耐力纵走路线，横贯阳明山火山群峰、擎天岗草原与大屯山系，兼具芒草山脊、硫磺地热与台北盆地全景。",
        "highlights": ["全程连翻多座火山峰头，体能消耗大，需准备充足饮水", "擎天岗与小油坑周边天气多变起雾快，备好防风防雨层"],
    },
    {
        "public_id": "tw-yushan-main",
        "osm_relation": 13678202,
        "country_code": "CN", "country": "中国", "admin_region": "台湾", "city": "南投",
        "name": "台湾玉山主峰步道 · 塔塔加线",
        "start": "塔塔加登山口", "end": "排云山庄 / 玉山主峰",
        "difficulty": "hard", "grade": "困难", "featured": True,
        "tags": ["高海拔", "百岳之首", "云海铁杉", "OSM 实测轨迹"],
        "desc": "攀登东亚最高峰玉山主峰（3952m）的经典步道，由塔塔加沿孟禄亭、白木林、排云山庄一路攀升至碎石风口与主峰之巅。",
        "highlights": ["进入玉山生态保护区须提前依规申请入园许可", "海拔跨越 2600m 至 3900m+，注意高反适应与防寒防风"],
    },
    {
        "public_id": "tw-zhuilu-old-trail",
        "osm_relation": 7419767,
        "country_code": "CN", "country": "中国", "admin_region": "台湾", "city": "花莲",
        "name": "台湾花莲 · 太鲁阁锥麓古道",
        "start": "燕子口吊桥", "end": "断崖驻在所方向",
        "difficulty": "moderate", "grade": "适中", "featured": False,
        "tags": ["大理石峡谷", "天空古道", "断崖绝壁", "OSM 实测轨迹"],
        "desc": "凿建于立雾溪北岸大理石绝壁上的百年历史古道，垂直落差逾五百米，俯瞰太鲁阁峡谷溪流与峭壁奇观。",
        "highlights": ["须提前申请太鲁阁入园许可，并密切关注震后/雨后开放公告", "断崖段路径狭窄，畏高者与强风降雨日切勿贸然通行"],
    },

    # ==================== 华东（浙 / 苏 / 皖 / 闽 / 赣 / 鲁） ====================
    {
        "public_id": "xihu-trail",
        "osm_relation": 21583093,
        "country_code": "CN", "country": "中国", "admin_region": "浙江", "city": "杭州",
        "name": "杭州西湖群山 · 标毅经典穿越线",
        "start": "老和山", "end": "西湖群山南线",
        "difficulty": "hard", "grade": "较难", "featured": True,
        "tags": ["西湖群山", "越野跑", "茶园", "OSM 实测轨迹"],
        "desc": "杭州户外经典「标毅线」OpenStreetMap 开源实测轨迹，串联西湖群山山脊、石阶古道与茶园山径，可按体能分段体验或全线穿越。",
        "highlights": ["沿线经过北高峰、十里琅珰等开阔山脊，可远眺西湖与钱塘江", "龙井、梅家坞周边下撤与补给点丰富，适合周末拉练", "雨后石阶青苔湿滑，建议穿着抓地力良好的越野鞋"],
    },
    {
        "public_id": "moganshan",
        "osm_relation": 4816635,
        "country_code": "CN", "country": "中国", "admin_region": "浙江", "city": "湖州",
        "name": "莫干山 · 莫干古道竹海线",
        "start": "莫干山镇", "end": "竹海古道高点",
        "difficulty": "easy", "grade": "轻松", "featured": False,
        "tags": ["竹海", "古道", "避暑", "OSM 实测轨迹"],
        "desc": "基于 OpenStreetMap 开源徒步关系整理的莫干山古道实测轨迹，穿行竹林古道与民国老别墅群之间，绿荫凉爽、节奏轻松。",
        "highlights": ["全程竹林遮荫率高，适合春秋季轻装漫步与避暑", "雨后石板古道易滑，建议穿防滑徒步鞋"],
    },
    {
        "public_id": "zj-tianmu-qijian",
        "osm_relation": 12390649,
        "country_code": "CN", "country": "中国", "admin_region": "浙江", "city": "杭州",
        "name": "浙江临安 · 天目七尖山脊穿越",
        "start": "西天目方向", "end": "东天目方向",
        "difficulty": "hard", "grade": "困难", "featured": False,
        "tags": ["华东虐线", "高山竹海", "山脊连穿", "OSM 实测轨迹"],
        "desc": "华东户外著名的天目山系高强度山脊穿越，串联仙人顶、龙王山等多座海拔一千五百米级山峰，云雾林相丰茂。",
        "highlights": ["山脊路况原始且多泥泞乱石，须备好轨迹导航与头灯", "冬季山顶常有雾凇冰雪，需配冰爪与保暖装备"],
    },
    {
        "public_id": "js-zijinshan",
        "osm_bbox_ways": [32.055, 118.820, 32.088, 118.875],
        "way_name_filter": "登山道",
        "country_code": "CN", "country": "中国", "admin_region": "江苏", "city": "南京",
        "name": "南京紫金山 · 钟山森林登山步道",
        "start": "蒋王庙 / 板仓登山口", "end": "头陀岭方向",
        "difficulty": "moderate", "grade": "适中", "featured": True,
        "tags": ["城市山林", "梧桐林荫", "古都全景", "OSM 实测轨迹"],
        "desc": "南京最经典的城市山地拉练步道网（整理自 OpenStreetMap 紫金山实测登山道），穿行茂密森林登顶头陀岭，俯瞰玄武湖与金陵城景。",
        "highlights": ["多条登山道可自由组合小环线，下撤交通极其方便", "清晨登顶常能邂逅云雾缭绕的玄武湖日出"],
    },
    {
        "public_id": "js-santaishan",
        "osm_relation": 16221253,
        "country_code": "CN", "country": "中国", "admin_region": "江苏", "city": "宿迁",
        "name": "江苏宿迁 · 三台山森林公园步行环线",
        "start": "衲田花海入口", "end": "林间观景步道",
        "difficulty": "easy", "grade": "轻松", "featured": False,
        "tags": ["森林花海", "休闲步道", "亲子友好", "OSM 实测轨迹"],
        "desc": "苏北丘陵稀缺的森林与花海步道，坡度平缓开阔，串联衲田花海、梨兰会林区与林荫木栈道。",
        "highlights": ["春赏梨兰、秋看红叶，适合轻松半日徒步"],
    },
    {
        "public_id": "huangshan",
        "osm_relation": 18970848,
        "country_code": "CN", "country": "中国", "admin_region": "安徽", "city": "黄山",
        "name": "黄山经典登山环线 · 奇松云海线",
        "start": "汤口 / 云谷寺方向", "end": "光明顶 / 玉屏方向",
        "difficulty": "hard", "grade": "困难", "featured": True,
        "tags": ["花岗岩峰林", "云海", "石阶陡升", "OSM 实测轨迹"],
        "desc": "基于 OpenStreetMap 开源徒步关系整理的黄山经典登山轨迹，串联奇松、怪石与高空石阶，海拔落差显著。",
        "highlights": ["全程连续花岗岩石阶，强烈建议携带护膝与登山杖", "山顶气候多变，夏季亦需备轻薄防风外套"],
    },
    {
        "public_id": "ah-huihang-gudao",
        "osm_relation": 12389867,
        "country_code": "CN", "country": "中国", "admin_region": "安徽", "city": "宣城",
        "name": "安徽绩溪 · 徽杭古道经典穿越",
        "start": "伏岭江南第一关", "end": "清凉峰镇永来村",
        "difficulty": "moderate", "grade": "适中", "featured": True,
        "tags": ["江南古道", "入门经典", "蓝天凹", "OSM 实测轨迹"],
        "desc": "华东人气最高的入门级长距古道，沿清溪石阶翻越江南第一关、黄茅培与海拔千米的蓝天凹，跨越皖浙省界。",
        "highlights": ["古道石板清晰、沿途补给成熟，非常适合新手首次跨省穿越", "春秋两季漫山杜鹃或红叶，蓝天凹山口风力较大注意防风"],
    },
    {
        "public_id": "fj-xiamen-shanhai",
        "osm_relation": 16829160,
        "country_code": "CN", "country": "中国", "admin_region": "福建", "city": "厦门",
        "name": "福建厦门 · 山海健康步道林海线",
        "start": "邮轮码头 / 狐尾山", "end": "五缘湾 / 观音山方向",
        "difficulty": "easy", "grade": "轻松", "featured": True,
        "tags": ["空中步道", "海岛风光", "城市山海", "OSM 实测轨迹"],
        "desc": "串联厦门本岛「八山三水」的标志性高空景观步道，以无障碍架空栈桥穿越林海与山脊，远眺鹭岛海岸与日落。",
        "highlights": ["全线视野通透，夕阳时分在狐尾山或盼归塔段景色绝美", "沿线多个出入口衔接市区公交，可按体力分段体验"],
    },
    {
        "public_id": "wugongshan",
        "osm_relation": 12390304,
        "country_code": "CN", "country": "中国", "admin_region": "江西", "city": "萍乡",
        "name": "武功山徒步穿越 · 金顶草甸线",
        "start": "沈子村方向", "end": "明月山 / 发云界方向",
        "difficulty": "hard", "grade": "困难", "featured": True,
        "tags": ["高山草甸", "日出", "露营", "OSM 实测轨迹"],
        "desc": "基于 OpenStreetMap 开源徒步关系整理的武功山经典山脊穿越实测轨迹，连绵高山草甸与云海视野开阔。海拔剖面由 30m 地形数据估算。",
        "highlights": ["金顶（白鹤峰）附近风力强劲，四季均需携带防风保暖层", "山脊多连续陡升与台阶，建议预留充足补给与体能余量", "轨迹源自 OpenStreetMap 社区实测共享（ODbL），出发前请核对景区开放通告"],
    },
    {
        "public_id": "jx-sanqingshan",
        "osm_relation": 18970781,
        "country_code": "CN", "country": "中国", "admin_region": "江西", "city": "上饶",
        "name": "江西上饶 · 三清山高空栈道环线",
        "start": "东部金沙 / 南部外双溪", "end": "西海岸 / 阳光海岸环线",
        "difficulty": "moderate", "grade": "适中", "featured": False,
        "tags": ["花岗岩峰林", "高空栈道", "云海日出", "OSM 实测轨迹"],
        "desc": "环绕三清山世界自然遗产花岗岩峰林的高空栈道大环线，串联南清园、巨蟒出山、西海岸与阳光海岸，步移景异。",
        "highlights": ["西海岸栈道平缓开阔，适合傍晚守候落日云海", "雨后放晴时峰林云海出现概率极高"],
    },
    {
        "public_id": "sd-taishan-hongmen",
        "osm_relation": 19818868,
        "country_code": "CN", "country": "中国", "admin_region": "山东", "city": "泰安",
        "name": "山东泰山 · 红门至玉皇顶经典登山道",
        "start": "红门宫", "end": "南天门 / 玉皇顶",
        "difficulty": "hard", "grade": "困难", "featured": True,
        "tags": ["五岳独尊", "十八盘", "夜爬日出", "OSM 实测轨迹"],
        "desc": "历代帝王封禅的泰山中路古御道，自红门出发经中天门、快活三里、十八盘直抵南天门与玉皇顶，逾六千级石阶气势恢宏。",
        "highlights": ["十八盘坡度极陡，夜爬务必带头灯与防风抓绒衣（山顶温差大）", "下山对膝盖冲击较大，建议搭配护膝或乘索道下撤"],
    },
    {
        "public_id": "sd-qingdao-coast",
        "osm_relation": 20436158,
        "country_code": "CN", "country": "中国", "admin_region": "山东", "city": "青岛",
        "name": "山东青岛 · 前海滨海木栈道",
        "start": "栈桥 / 八大关方向", "end": "小麦岛 / 石老人海岸",
        "difficulty": "easy", "grade": "轻松", "featured": False,
        "tags": ["海岸木栈道", "红瓦绿树", "城市漫步", "OSM 实测轨迹"],
        "desc": "沿着青岛南部曲折海岸线展开的滨海景观步道，串联海湾礁石、八大关历史建筑与小麦岛草坪海景。",
        "highlights": ["海风惬意，适合全天候慢行与看海放空", "晴日午后逆光海面极美，注意防风防晒"],
    },

    # ==================== 华南（粤 / 桂 / 琼） ====================
    {
        "public_id": "wutongshan",
        "osm_relation": 7289227,
        "country_code": "CN", "country": "中国", "admin_region": "广东", "city": "深圳",
        "name": "深圳梧桐绿道 · 生态山林漫行线",
        "start": "东湖 / 仙湖方向", "end": "梧桐山脚生态绿道",
        "difficulty": "easy", "grade": "轻松", "featured": False,
        "tags": ["城市绿道", "湖光山色", "轻徒步", "OSM 实测轨迹"],
        "desc": "基于 OpenStreetMap 开源关系整理的深圳梧桐绿道实测线路，依山傍水穿行于深圳水库与梧桐山麓之间，树荫繁茂、适合日常休闲徒步。",
        "highlights": ["沿线坡度温和、补给便利，非常适合周末半日轻松漫步", "可衔接梧桐山多条登山道进阶登顶鹏城第一峰"],
    },
    {
        "public_id": "gd-kunpeng-1",
        "osm_relation": 17606656,
        "country_code": "CN", "country": "中国", "admin_region": "广东", "city": "深圳",
        "name": "深圳鲲鹏径 · 第 1 段（凤凰山—铁岗）",
        "start": "凤凰山飞云顶起点", "end": "铁岗水库方向",
        "difficulty": "moderate", "grade": "适中", "featured": True,
        "tags": ["鲲鹏径", "远足径", "大湾区步道", "OSM 实测轨迹"],
        "desc": "深圳 200 公里「鲲鹏径」的开篇第一段，自西部凤凰山起程穿行林间手作土路与山脊步道，体验都市边缘的自然野趣。",
        "highlights": ["沿线设有鲲鹏径官方里程标识，路况多为自然土径与防火道", "夏季湿热，请携带充足饮水与防蚊用品"],
    },
    {
        "public_id": "gd-gz-huomao",
        "osm_relation": 19008774,
        "country_code": "CN", "country": "中国", "admin_region": "广东", "city": "广州",
        "name": "广州经典拉练 · 火帽线（火炉山—帽峰山）",
        "start": "火炉山森林公园", "end": "帽峰山",
        "difficulty": "hard", "grade": "困难", "featured": False,
        "tags": ["广府经典", "山脊连穿", "越野拉练", "OSM 实测轨迹"],
        "desc": "广州户外圈家喻户晓的经典耐力拉练线，从火炉山一路向北翻越凤凰山直抵帽峰山，起伏密集、林径丰富。",
        "highlights": ["全程累计爬升不小，建议合理配速并在龙洞/柯木塱补水", "雨后黄泥土路较滑，穿防滑鞋并留意分岔路标"],
    },
    {
        "public_id": "gx-lijiang-trek",
        "osm_relation": 18952585,
        "country_code": "CN", "country": "中国", "admin_region": "广西", "city": "桂林",
        "name": "广西桂林 · 漓江杨堤至兴坪徒步精华线",
        "start": "杨堤码头", "end": "九马画山 / 兴坪古镇",
        "difficulty": "easy", "grade": "轻松", "featured": True,
        "tags": ["喀斯特峰林", "江岸田园", "经典慢行", "OSM 实测轨迹"],
        "desc": "中国最负盛名的江岸田园徒步线之一，沿漓江百里画廊穿行竹林、鹅卵石滩与喀斯特孤峰之间，途中经过九马画山与黄布倒影。",
        "highlights": ["途中涉及短途渡船横渡漓江，请留意现场渡口营运时间", "春季烟雨漓江与秋季澄澈江面各有韵味，非常适合慢游"],
    },
    {
        "public_id": "hi-wuzhishan",
        "osm_bbox_ways": [18.860, 109.660, 18.920, 109.730],
        "country_code": "CN", "country": "中国", "admin_region": "海南", "city": "五指山",
        "name": "海南五指山 · 热带雨林登山道",
        "start": "水满乡雨林入口", "end": "五指山一峰 / 二峰方向",
        "difficulty": "hard", "grade": "困难", "featured": True,
        "tags": ["热带雨林", "海南屋脊", "木栈道攀爬", "OSM 实测轨迹"],
        "desc": "穿越海南热带雨林国家公园核心山林的登山路径（整理自 OpenStreetMap 实测步道），沿峡谷雨林栈道向五指山高海拔峰脊攀升。",
        "highlights": ["热带雨林湿度大、部分木阶与树根湿滑，建议备防蚂蟥袜与手套", "出发前请确认海南热带雨林国家公园实时开放区域与天气"],
    },

    # ==================== 华中（豫 / 鄂 / 湘） ====================
    {
        "public_id": "ha-nantaihang",
        "osm_relation": 17816374,
        "country_code": "CN", "country": "中国", "admin_region": "河南", "city": "新乡",
        "name": "河南新乡 · 南太行绝壁穿越线",
        "start": "双底 / 马武寨方向", "end": "抱犊 / 郭亮绝壁方向",
        "difficulty": "hard", "grade": "困难", "featured": True,
        "tags": ["丹崖绝壁", "挂壁公路", "太行峡谷", "OSM 实测轨迹"],
        "desc": "中国最壮阔的北方红岩峡谷经典穿越线，穿行于太行山赤壁断崖、清幽峡谷与深山古村落之间，地形磅礴雄浑。",
        "highlights": ["路线跨豫晋交界且多陡崖碎石路，强烈建议结伴并携带离线轨迹", "秋季满山红叶与太行红岩相映，是全年最佳徒步窗口"],
    },
    {
        "public_id": "hb-sanxia-longji",
        "osm_relation": 22219183,
        "country_code": "CN", "country": "中国", "admin_region": "湖北", "city": "宜昌",
        "name": "湖北宜昌 · 三峡龙脊山脊徒步线",
        "start": "西陵峡北岸登山口", "end": "龙脊峰顶观江台",
        "difficulty": "moderate", "grade": "适中", "featured": True,
        "tags": ["西陵峡", "山脊观江", "峡谷日落", "OSM 实测轨迹"],
        "desc": "近年走红华中户外圈的西陵峡高空山脊线，沿着如巨龙蜿蜒的岩脊攀升，居高临下饱览三峡大坝上游江湾与群山暮色。",
        "highlights": ["山脊开阔无遮挡，观景体验极佳，注意防晒防风", "傍晚下撤请随身携带头灯，切勿摸黑走碎石坡"],
    },
    {
        "public_id": "hn-bamianshan",
        "osm_relation": 19258654,
        "country_code": "CN", "country": "中国", "admin_region": "湖南", "city": "郴州",
        "name": "湖南郴州 · 八面山高山草原环线",
        "start": "桂东青娥仙方向", "end": "八面山草甸山脊环线",
        "difficulty": "moderate", "grade": "适中", "featured": True,
        "tags": ["南方草甸", "云海日出", "湘南山脊", "OSM 实测轨迹"],
        "desc": "湘南桂东海拔两千米级的连绵高山草甸环线，视野酷似武功山而游人更少，风起云涌时草浪翻滚。",
        "highlights": ["山顶开阔风大且早晚温差明显，务必携带防风衣", "草甸岔路较多，全程跟随离线轨迹更为稳妥"],
    },
    {
        "public_id": "hn-jiucailing",
        "osm_relation": 19726239,
        "country_code": "CN", "country": "中国", "admin_region": "湖南", "city": "永州",
        "name": "湖南永州 · 都庞岭韭菜岭穿越线",
        "start": "大源村", "end": "韭菜岭主峰（2009m）",
        "difficulty": "hard", "grade": "困难", "featured": False,
        "tags": ["湘南最高峰", "高山杜鹃", "原始溯溪", "OSM 实测轨迹"],
        "desc": "湘南户外代表性挑战线路，溯溪入林一路拔高登顶海拔两千米的韭菜岭主峰，途经千家峒古迹与高山草坡。",
        "highlights": ["涉水路段多且山高林密，须做好防潮防水并评估雨季山洪风险", "五月初高山杜鹃盛开时最为壮观"],
    },

    # ==================== 华北（冀 / 晋 / 蒙） ====================
    {
        "public_id": "he-jinshanling",
        "osm_bbox_ways": [40.665, 117.210, 40.705, 117.290],
        "country_code": "CN", "country": "中国", "admin_region": "河北", "city": "承德",
        "name": "河北承德 · 金山岭长城脊线徒步",
        "start": "砖垛口 / 沙岭口", "end": "东五眼楼方向",
        "difficulty": "moderate", "grade": "适中", "featured": True,
        "tags": ["明长城精华", "摄影圣地", "敌楼连穿", "OSM 实测轨迹"],
        "desc": "被誉为「万里长城，金山独秀」的金山岭长城核心徒步路径（整理自 OpenStreetMap 实测长城步道），敌楼密集、视野雄浑。",
        "highlights": ["清晨日出与傍晚金色斜阳下的敌楼光影极为震撼", "部分原生态城砖段落凹凸不平，穿抓地徒步鞋更安全"],
    },
    {
        "public_id": "sx-wutaishan",
        "osm_relation": 19309089,
        "country_code": "CN", "country": "中国", "admin_region": "山西", "city": "忻州",
        "name": "山西忻州 · 五台山经典大朝台环线",
        "start": "鸿门岩 / 东台方向", "end": "北台—中台—西台—南台环线",
        "difficulty": "hard", "grade": "困难", "featured": True,
        "tags": ["华北屋脊", "高山草甸", "人文朝台", "OSM 实测轨迹"],
        "desc": "中国最具传奇色彩的高山草甸长距徒步环线，依次串联东、北、中、西、南五座海拔近三千米的台顶，视野辽阔苍茫。",
        "highlights": ["台顶海拔 2500m–3061m，夏季亦可能突降大风冰雹，冲锋衣必备", "通常分 2–3 天轻装完成，合理规划沿途挂单或台怀镇休整"],
    },
    {
        "public_id": "nm-arxan-tianchi",
        "osm_bbox_ways": [47.250, 120.350, 47.400, 120.650],
        "way_name_filter": "步道",
        "country_code": "CN", "country": "中国", "admin_region": "内蒙古", "city": "兴安盟",
        "name": "内蒙古阿尔山 · 火山天池与石塘林步道",
        "start": "阿尔山天池 / 三潭峡", "end": "石塘林熔岩台地",
        "difficulty": "easy", "grade": "轻松", "featured": True,
        "tags": ["火山天池", "大兴安岭", "白桦秋色", "OSM 实测轨迹"],
        "desc": "串联大兴安岭西南麓阿尔山天池、三潭峡、地池与石塘林的火山森林步道（整理自 OpenStreetMap 实测步道），熔岩地貌与落叶松林交织。",
        "highlights": ["九月中下旬金秋白桦与兴安落叶松漫山金黄，堪称摄影天堂", "高纬度地区昼夜温差大，秋季亦需带防风保暖外套"],
    },

    # ==================== 西南（川 / 滇 / 黔 / 藏） ====================
    {
        "public_id": "changpinggou",
        "osm_relation": 17822607,
        "country_code": "CN", "country": "中国", "admin_region": "四川", "city": "阿坝",
        "name": "四姑娘山 · 长坪沟至毕棚沟穿越（长穿毕）",
        "start": "长坪沟口", "end": "毕棚沟上海子",
        "difficulty": "hard", "grade": "高海拔重装", "featured": True,
        "tags": ["高海拔", "雪山", "经典重装", "OSM 实测轨迹"],
        "desc": "中国经典高海拔徒步线「长穿毕」OpenStreetMap 开源实测轨迹，沿长坪沟河谷一路抬升，翻越垭口直抵毕棚沟，雪山、原始森林与高山草甸交替呈现。",
        "highlights": ["全程平均海拔 3400m 以上，须预留高反适应日并按规定办理入山登记", "垭口区域风雪变化快，冲锋衣、保暖层与头灯必不可少", "路线数据源自 OpenStreetMap（ODbL），出行前请向当地保护区核实开放状态"],
    },
    {
        "public_id": "sc-emeishan",
        "osm_relation": 13567761,
        "country_code": "CN", "country": "中国", "admin_region": "四川", "city": "乐山",
        "name": "四川乐山 · 峨眉山万年寺登顶古道",
        "start": "清音阁 / 万年寺", "end": "雷洞坪 / 金顶方向",
        "difficulty": "hard", "grade": "困难", "featured": False,
        "tags": ["云海佛光", "古刹石阶", "大爬升", "OSM 实测轨迹"],
        "desc": "从清音阁经万年寺、洗象池直抵金顶的峨眉山经典徒步朝圣古道，累计爬升超两千米，跨越亚热带常绿林至冷杉云海。",
        "highlights": ["山路漫长通常安排 2 天完成，沿途寺庙与驿站补给完善", "生态猴区请收好外挂食物与塑料袋，文明保持安全距离"],
    },
    {
        "public_id": "sc-qizanggou",
        "osm_relation": 12390888,
        "country_code": "CN", "country": "中国", "admin_region": "四川", "city": "阿坝",
        "name": "四川松潘 · 七藏沟高山海子穿越",
        "start": "卡卡沟口", "end": "长海子 / 鱼海子方向",
        "difficulty": "hard", "grade": "高海拔重装", "featured": False,
        "tags": ["高山海子", "雪山草甸", "九寨毗邻", "OSM 实测轨迹"],
        "desc": "毗邻九寨沟与黄龙的秘境高山河谷穿越线，串连长海子、红星海子与高原牧场，保持原始静谧的川西风光。",
        "highlights": ["海拔 3500m–4200m，须提前做好高反适应与高原失温防护", "进入高原保护区域请遵循当地林草及环保管理规定"],
    },
    {
        "public_id": "yn-hutiaoxia",
        "osm_relation": 18731549,
        "country_code": "CN", "country": "中国", "admin_region": "云南", "city": "迪庆",
        "name": "云南香格里拉 · 虎跳峡高路经典徒步",
        "start": "纳西雅阁 / 28 道拐", "end": "茶马客栈 / Halfway / Tina's",
        "difficulty": "moderate", "grade": "适中", "featured": True,
        "tags": ["世界级峡谷", "玉龙雪山", "茶马古道", "OSM 实测轨迹"],
        "desc": "位列世界十大经典徒步线之一的虎跳峡高路，隔金沙江直面玉龙雪山十三峰与哈巴雪山对峙，途经二十八道拐与爽死你阳台。",
        "highlights": ["沿途客栈成熟，1.5–2 天轻装即可走完，非常适合海外及国内首趟高原徒步", "雨季（7–8月）山体易落石，务必实时关注景区通行提示"],
    },
    {
        "public_id": "yn-yubeng-ice-lake",
        "osm_relation": 19700005,
        "country_code": "CN", "country": "中国", "admin_region": "云南", "city": "迪庆",
        "name": "云南梅里雪山 · 雨崩冰湖线",
        "start": "上雨崩村", "end": "笑农大本营 / 冰湖",
        "difficulty": "hard", "grade": "高海拔", "featured": True,
        "tags": ["梅里雪山", "冰川海子", "原始云杉林", "OSM 实测轨迹"],
        "desc": "深入梅里雪山腹地的灵魂徒步线，自上雨崩村穿行原始冷杉林、翻越笑农垭口、经中日联合登山大本营抵达碧绿圣洁的雪山冰湖。",
        "highlights": ["海拔从 3100m 升至 3900m，放慢节奏防高反，午后易起风雪", "建议早起出发，确保下午 14:00 前从冰湖启程返村"],
    },
    {
        "public_id": "yn-gaoligong",
        "osm_relation": 23126665,
        "country_code": "CN", "country": "中国", "admin_region": "云南", "city": "保山",
        "name": "云南保山 · 高黎贡山南斋公房古道",
        "start": "百花岭方向", "end": "南斋公房垭口",
        "difficulty": "hard", "grade": "困难", "featured": False,
        "tags": ["南方丝绸之路", "生物多样性", "原始雨林", "OSM 实测轨迹"],
        "desc": "穿越「世界物种基因库」高黎贡山的茶马古道精华段，沿青石古驿道翻越海拔三千米的南斋公房垭口，植被垂直带谱极为罕见。",
        "highlights": ["林间多雾湿润，防雨防滑装备必备", "进入保护区请严格遵守当地报备与向导规定"],
    },
    {
        "public_id": "gz-fanjingshan",
        "osm_bbox_ways": [27.870, 108.660, 27.940, 108.760],
        "country_code": "CN", "country": "中国", "admin_region": "贵州", "city": "铜仁",
        "name": "贵州铜仁 · 梵净山万步云梯森林步道",
        "start": "黑湾河山门", "end": "蘑菇石 / 红云金顶方向",
        "difficulty": "hard", "grade": "困难", "featured": True,
        "tags": ["天空之城", "武陵主峰", "云海栈道", "OSM 实测轨迹"],
        "desc": "攀登武陵山脉主峰梵净山的森林栈道与万步云梯（整理自 OpenStreetMap 实测登山道），穿行黔金丝猴栖息的原始林海直上孤峰云海。",
        "highlights": ["累计阶梯逾八千级，上下山均可按体力与景区索道灵活组合", "山顶风大雾重，旺季须提前在官方平台预约入园门票"],
    },
    {
        "public_id": "xz-kailash-kora",
        "osm_relation": 1661963,
        "country_code": "CN", "country": "中国", "admin_region": "西藏", "city": "阿里",
        "name": "西藏阿里 · 冈仁波齐神山转山外环",
        "start": "塔尔钦", "end": "止热寺—卓玛拉山口—祖楚寺环线",
        "difficulty": "hard", "grade": "极高海拔", "featured": True,
        "tags": ["世界中心", "5630m垭口", "人文圣地", "OSM 实测轨迹"],
        "desc": "享誉世界的西藏阿里冈仁波齐转山经典外环线，自塔尔钦顺时针绕行神山，翻越海拔 5630 米的卓玛拉山口，全程震撼庄严。",
        "highlights": ["极高海拔区域（4600m–5630m），务必提前办理边防证并充分高反适应", "通常分 2–3 天完成，沿途止热寺与祖楚寺可休整补给"],
    },
    {
        "public_id": "xz-dakpa-sheri",
        "osm_relation": 11520357,
        "country_code": "CN", "country": "中国", "admin_region": "西藏", "city": "山南",
        "name": "西藏山南 · 扎日神山圣境转山线",
        "start": "扎日乡", "end": "神山垭口环线",
        "difficulty": "hard", "grade": "极高海拔", "featured": False,
        "tags": ["藏南秘境", "雪山河谷", "原始林海", "OSM 实测轨迹"],
        "desc": "位于西藏山南隆子县的古老转山路线，融合高原冰川垭口与藏东南湿润原始森林地貌，风景壮阔原始。",
        "highlights": ["涉边地区须提前办理山南隆子边防证，严格遵守当地管理", "气候多雨雪，高海拔徒步务必结伴并备齐防失温装备"],
    },

    # ==================== 西北（陕 / 甘 / 青 / 宁 / 新） ====================
    {
        "public_id": "sn-huashan",
        "osm_relation": 18960845,
        "country_code": "CN", "country": "中国", "admin_region": "陕西", "city": "渭南",
        "name": "陕西华山 · 自古华山一条路登顶线",
        "start": "玉泉院", "end": "北峰—苍龙岭—东峰方向",
        "difficulty": "hard", "grade": "困难", "featured": True,
        "tags": ["奇险天下第一山", "千尺幢", "夜爬日出", "OSM 实测轨迹"],
        "desc": "从玉泉院出发经回心石、千尺幢、百尺峡、老君犁沟直上北峰与东峰的华山经典徒步线，绝壁花岗岩险峻奇绝。",
        "highlights": ["铁链陡阶极多，强烈建议准备防滑手套与头灯", "下山体能消耗大，可灵活搭配西峰或北峰索道下撤"],
    },
    {
        "public_id": "sn-qinling-guanglu",
        "osm_relation": 20422045,
        "country_code": "CN", "country": "中国", "admin_region": "陕西", "city": "西安",
        "name": "陕西秦岭 · 光头山至冰晶顶山脊线",
        "start": "秦岭分水岭方向", "end": "鹿角梁 / 冰晶顶方向",
        "difficulty": "hard", "grade": "困难", "featured": False,
        "tags": ["秦岭脊梁", "高山草甸", "冷杉雾凇", "OSM 实测轨迹"],
        "desc": "西安户外知名的秦岭高海拔山脊穿越带，穿梭于南北气候分界线的高山草甸与太白红杉之间。",
        "highlights": ["秦岭核心保护区须提前核查最新封山与准入政策，切勿违规闯入", "山区气候瞬息万变，失温风险高，须做好万全准备"],
    },
    {
        "public_id": "gs-zhagana",
        "osm_relation": 19111340,
        "country_code": "CN", "country": "中国", "admin_region": "甘肃", "city": "甘南",
        "name": "甘肃甘南 · 扎尕那石城至迭山穿越",
        "start": "扎尕那藏寨", "end": "神王庙 / 高山石峰垭口",
        "difficulty": "hard", "grade": "高海拔", "featured": True,
        "tags": ["石城秘境", "洛克之路", "藏寨草甸", "OSM 实测轨迹"],
        "desc": "探险家洛克赞誉的「亚当和夏娃诞生地」扎尕那经典徒步线，四周巍峨石灰岩峭壁合围藏寨青稞梯田，翻越垭口视野绝美。",
        "highlights": ["海拔 3000m–4100m，六至八月漫山野花、十月彩林层叠", "高海拔徒步注意防晒防风与午后雷阵雨"],
    },
    {
        "public_id": "qh-qilian-menyuan",
        "osm_relation": 19479076,
        "country_code": "CN", "country": "中国", "admin_region": "青海", "city": "海北",
        "name": "青海海北 · 祁连山冷龙岭门源线",
        "start": "门源高地方向", "end": "冷龙岭雪峰垭口",
        "difficulty": "hard", "grade": "高海拔重装", "featured": True,
        "tags": ["祁连雪峰", "河谷草场", "岗什卡眺望", "OSM 实测轨迹"],
        "desc": "纵穿祁连山东段冷龙岭的壮阔高海拔徒步走廊，雪峰、冰川融水与高山牧场交织，夏季更可衔接门源百里油菜花海。",
        "highlights": ["高海拔地区昼夜温差极大，必备羽绒与防风冲锋衣", "出发前核对祁连山国家公园最新通行与向导要求"],
    },
    {
        "public_id": "nx-helanshan",
        "osm_bbox_ways": [38.700, 105.870, 38.790, 105.980],
        "country_code": "CN", "country": "中国", "admin_region": "宁夏", "city": "银川",
        "name": "宁夏银川 · 贺兰山苏峪口峡谷步道",
        "start": "苏峪口国家森林公园", "end": "青松岭 / 樱桃谷方向",
        "difficulty": "moderate", "grade": "适中", "featured": True,
        "tags": ["塞上雄关", "岩羊栖息", "苍茫山脊", "OSM 实测轨迹"],
        "desc": "宁夏最具代表性的山地峡谷徒步线路（整理自 OpenStreetMap 贺兰山实测路径），沿苍劲红岩峡谷攀升，常能邂逅成群野生岩羊。",
        "highlights": ["西北气候干燥紫外线强，备足饮水与防晒装备", "晴日登高可东眺银川平原与黄河塞上江南风貌"],
    },
    {
        "public_id": "xj-wusun-gudao",
        "osm_relation": 17573223,
        "country_code": "CN", "country": "中国", "admin_region": "新疆", "city": "伊犁",
        "name": "新疆伊犁 · 乌孙古道（天堂湖穿越）",
        "start": "琼库什台", "end": "天堂湖 / 黑英山方向",
        "difficulty": "hard", "grade": "高海拔重装", "featured": True,
        "tags": ["中国顶级重装", "天堂湖", "天山秘境", "OSM 实测轨迹"],
        "desc": "中国最负盛名的顶级长距徒步线之一，自北疆琼库什台翻越天山腹地，直抵镶嵌在雪山群峰间的湛蓝天堂湖（阿克库勒湖）。",
        "highlights": ["长距重装路线通常需 6–7 天，涉及多次冰河涉水，强烈建议报备并聘请专业领队", "6–9 月为主要窗口期，行前务必确认融雪期河水水位安全"],
    },
    {
        "public_id": "xj-kalajun",
        "osm_relation": 20617414,
        "country_code": "CN", "country": "中国", "admin_region": "新疆", "city": "伊犁",
        "name": "新疆伊犁 · 喀拉峻立体草原环线",
        "start": "喀拉峻草原方向", "end": "阔克苏大峡谷 / 鲜花台",
        "difficulty": "hard", "grade": "困难", "featured": False,
        "tags": ["人体草原", "天山雪岭", "五花草甸", "OSM 实测轨迹"],
        "desc": "行走于世界自然遗产天山喀拉峻立体草原与深邃河谷之上，起伏柔美的丘陵草甸与远方银装天山同框。",
        "highlights": ["每年 5 月下旬至 6 月中旬五花草甸盛放，色彩层次最美", "长距分段体验均可，注意草原防风与补水"],
    },
    {
        "public_id": "xj-cheshi-gudao",
        "osm_relation": 20733468,
        "country_code": "CN", "country": "中国", "admin_region": "新疆", "city": "昌吉",
        "name": "新疆昌吉 · 天山车师古道穿越",
        "start": "吉木萨尔泉子街", "end": "琼达坂 / 吐鲁番方向",
        "difficulty": "hard", "grade": "高海拔", "featured": False,
        "tags": ["两千年古道", "南北疆通道", "冰川达坂", "OSM 实测轨迹"],
        "desc": "跨越天山东段南北麓的两千年丝路古通道，一天之内体验北疆松林草甸、高寒达坂碎石坡与南疆干热红岩峡谷的剧烈反差。",
        "highlights": ["翻越海拔三千四百米琼达坂，气候转换显著", "适合 2–3 天轻重装穿越，行前确认当地通行报备要求"],
    },

    # ==================== 东北（辽 / 吉 / 黑） ====================
    {
        "public_id": "ln-yuanbaoshan",
        "osm_relation": 21097783,
        "country_code": "CN", "country": "中国", "admin_region": "辽宁", "city": "丹东",
        "name": "辽宁丹东 · 元宝山至锦江山脊线",
        "start": "元宝山公园", "end": "锦江山制高点",
        "difficulty": "easy", "grade": "轻松", "featured": True,
        "tags": ["鸭绿江远眺", "边境山城", "森林步道", "OSM 实测轨迹"],
        "desc": "串联丹东元宝山与锦江山的城市森林山脊线，林荫清爽、路况友好，登高可一览鸭绿江两岸与边境山城全景。",
        "highlights": ["春秋银杏与红叶季景色尤为迷人，适合半日休闲拉练", "城市周边补给便捷，老少皆宜"],
    },
    {
        "public_id": "jl-changbaishan",
        "osm_bbox_ways": [42.000, 128.020, 42.085, 128.110],
        "country_code": "CN", "country": "中国", "admin_region": "吉林", "city": "延边",
        "name": "吉林长白山 · 北坡天池与绿渊潭步道",
        "start": "瀑布 / 绿渊潭", "end": "天文峰天池观景脊",
        "difficulty": "moderate", "grade": "适中", "featured": True,
        "tags": ["火山天池", "高山苔原", "长白瀑布", "OSM 实测轨迹"],
        "desc": "串联长白山北坡绿渊潭、小天池、长白瀑布与天文峰天池观景步道的经典路线（整理自 OpenStreetMap 实测步道），感受火山地质与岳桦林奇观。",
        "highlights": ["长白山天池海拔两千六百米且风极大，夏季亦务必携带防风厚外套", "景区实行分时段预约与环保车接驳，行前留意官方天气通告"],
    },
    {
        "public_id": "hl-jingpohu",
        "osm_bbox_ways": [44.000, 128.900, 44.090, 129.020],
        "country_code": "CN", "country": "中国", "admin_region": "黑龙江", "city": "牡丹江",
        "name": "黑龙江牡丹江 · 镜泊湖火山瀑布步道",
        "start": "吊水楼瀑布入口", "end": "火山堰塞湖滨步道",
        "difficulty": "easy", "grade": "轻松", "featured": True,
        "tags": ["火山堰塞湖", "玄武岩峡谷", "避暑森林", "OSM 实测轨迹"],
        "desc": "沿中国最大高山火山堰塞湖镜泊湖与吊水楼玄武岩大瀑布展开的生态步道（整理自 OpenStreetMap 实测路径），林水相依、清凉舒朗。",
        "highlights": ["盛夏避暑绝佳去处，丰水期吊水楼瀑布气势尤为壮观", "冬季冰瀑雾凇奇观同样极具特色，注意防滑保暖"],
    },
]


def overpass_post(ql: str) -> dict:
    data = urllib.parse.urlencode({"data": ql}).encode("utf-8")
    last_err = None
    for attempt in range(5):
        url = OVERPASS_URLS[attempt % len(OVERPASS_URLS)]
        req = urllib.request.Request(
            url, data=data,
            headers={"User-Agent": "WalkEarth-OSM-Importer/2.1 (https://yueyaogu.top/walkearth)"},
        )
        try:
            with urllib.request.urlopen(req, timeout=75) as resp:
                return json.loads(resp.read().decode("utf-8"))
        except Exception as e:
            last_err = e
            wait = 2.5 * (attempt + 1)
            print(f"  Overpass retry {attempt + 1} ({url}): {e} -> sleep {wait:.1f}s")
            time.sleep(wait)
    raise last_err


def query_overpass_relations(rel_ids: list[int]) -> dict[int, dict]:
    cache_path = DATA / "osm-relations-cache.json"
    cached: dict[str, dict] = {}
    if cache_path.is_file():
        try:
            cached = json.loads(cache_path.read_text(encoding="utf-8"))
        except Exception:
            cached = {}

    missing = [rid for rid in rel_ids if str(rid) not in cached]
    if missing:
        # Query in gentle batches of 8 to avoid Overpass timeouts
        for i in range(0, len(missing), 8):
            batch = missing[i:i + 8]
            id_list = ",".join(str(rid) for rid in batch)
            ql = f"[out:json][timeout:65];relation(id:{id_list});out geom;"
            print(f"Fetching OSM relations batch {i // 8 + 1}: {batch}")
            payload = overpass_post(ql)
            for el in payload.get("elements", []):
                if el.get("type") == "relation":
                    cached[str(el["id"])] = el
            cache_path.parent.mkdir(parents=True, exist_ok=True)
            cache_path.write_text(json.dumps(cached, ensure_ascii=False), encoding="utf-8")
            if i + 8 < len(missing):
                time.sleep(1.5)

    return {rid: cached[str(rid)] for rid in rel_ids if str(rid) in cached}


def query_overpass_bbox_ways(item: dict) -> tuple[list[list[list[float]]], int | None]:
    cache_path = DATA / "osm-ways-cache.json"
    cached: dict[str, dict] = {}
    if cache_path.is_file():
        try:
            cached = json.loads(cache_path.read_text(encoding="utf-8"))
        except Exception:
            cached = {}

    pid = item["public_id"]
    if pid not in cached:
        s, w, n, e = item["osm_bbox_ways"]
        ql = f'[out:json][timeout:45];way["highway"~"path|footway|steps|track"]({s},{w},{n},{e});out tags geom;'
        print(f"Fetching OSM mountain ways for {pid} ({s},{w},{n},{e})")
        payload = overpass_post(ql)
        cached[pid] = {"elements": payload.get("elements", [])}
        cache_path.parent.mkdir(parents=True, exist_ok=True)
        cache_path.write_text(json.dumps(cached, ensure_ascii=False), encoding="utf-8")
        time.sleep(1.2)

    elements = cached[pid].get("elements", [])
    name_filter = item.get("way_name_filter")
    if name_filter:
        filtered = [el for el in elements if name_filter in (el.get("tags", {}).get("name") or "")]
        if len(filtered) >= 3:
            elements = filtered

    raw_ways: list[list[list[float]]] = []
    primary_way_id: int | None = None
    best_len = -1
    for el in elements:
        geom = el.get("geometry") or []
        pts = [[round(pt["lon"], 6), round(pt["lat"], 6)] for pt in geom if "lon" in pt and "lat" in pt]
        if len(pts) >= 2:
            raw_ways.append(pts)
            if len(pts) > best_len:
                best_len = len(pts)
                primary_way_id = el.get("id")

    chains = stitch_way_list(raw_ways)
    # Keep up to top 6 meaningful trail chains (filter tiny 2-node stubs)
    chains = [c for c in chains if seg_length_m(c) >= 250][:6] or chains[:4]
    return chains, primary_way_id


def _pt_close(a: list[float], b: list[float], tol: float = 0.00018) -> bool:
    return abs(a[0] - b[0]) < tol and abs(a[1] - b[1]) < tol


def seg_length_m(seg: list[list[float]]) -> float:
    return sum(haversine_m(seg[i - 1], seg[i]) for i in range(1, len(seg)))


def stitch_way_list(raw_ways: list[list[list[float]]]) -> list[list[list[float]]]:
    if not raw_ways:
        return []
    chains: list[list[list[float]]] = []
    unused = list(raw_ways)
    while unused:
        chain = list(unused.pop(0))
        changed = True
        while changed:
            changed = False
            for i, way in enumerate(unused):
                if _pt_close(chain[-1], way[0]):
                    chain.extend(way[1:])
                elif _pt_close(chain[-1], way[-1]):
                    chain.extend(list(reversed(way))[1:])
                elif _pt_close(chain[0], way[-1]):
                    chain = way[:-1] + chain
                elif _pt_close(chain[0], way[0]):
                    chain = list(reversed(way))[:-1] + chain
                else:
                    continue
                unused.pop(i)
                changed = True
                break
        if len(chain) >= 2:
            chains.append(chain)
    chains.sort(key=seg_length_m, reverse=True)
    return chains


def stitch_osm_ways(relation: dict) -> list[list[list[float]]]:
    raw_ways: list[list[list[float]]] = []
    for member in relation.get("members", []):
        if member.get("type") != "way":
            continue
        geom = member.get("geometry") or []
        pts = [[round(pt["lon"], 6), round(pt["lat"], 6)] for pt in geom if "lon" in pt and "lat" in pt]
        if len(pts) >= 2:
            raw_ways.append(pts)
    chains = stitch_way_list(raw_ways)
    if not chains:
        raise ValueError(f"Relation {relation.get('id')} has no way geometry")
    # Limit extreme multi-branch relations to top 16 segments & cap total points around ~1800
    chains = chains[:16]
    total_pts = sum(len(c) for c in chains)
    if total_pts > 2000:
        stride = math.ceil(total_pts / 1600)
        decimated = []
        for c in chains:
            if len(c) <= 4:
                decimated.append(c)
            else:
                pts = c[::stride]
                if pts[-1] != c[-1]:
                    pts.append(c[-1])
                decimated.append(pts)
        chains = decimated
    return chains


def simplify_preview(segments: list[list[list[float]]], max_points: int = 36) -> list[list[float]]:
    flat = [pt for seg in segments for pt in seg]
    if len(flat) <= max_points:
        return [[p[0], p[1]] for p in flat]
    last = len(flat) - 1
    out = [[flat[round(i * last / (max_points - 1))][0], flat[round(i * last / (max_points - 1))][1]] for i in range(max_points - 1)]
    out.append([flat[last][0], flat[last][1]])
    return out


def bbox_of(segments):
    xs = [p[0] for seg in segments for p in seg]
    ys = [p[1] for seg in segments for p in seg]
    return [min(xs), min(ys), max(xs), max(ys)]


def build_gpx(name_text: str, credit: str, segs: list[list[list[float]]]) -> bytes:
    name = escape(name_text)
    desc = escape(credit)
    seg_xml = []
    for seg in segs:
        pts_xml = "\n".join(f'<trkpt lat="{p[1]}" lon="{p[0]}"><ele>{p[2]}</ele></trkpt>' for p in seg)
        seg_xml.append(f"<trkseg>\n{pts_xml}\n</trkseg>")
    xml = (
        '<?xml version="1.0" encoding="UTF-8"?>\n'
        '<gpx xmlns="http://www.topografix.com/GPX/1/1" version="1.1" creator="WalkEarth">'
        f"<metadata><name>{name}</name><desc>{desc}</desc></metadata>"
        f"<trk><name>{name}</name>{''.join(seg_xml)}</trk></gpx>\n"
    )
    return xml.encode("utf-8")


def build_kml(name_text: str, credit: str, segs: list[list[list[float]]]) -> bytes:
    name = escape(name_text)
    desc = escape(credit)
    if len(segs) == 1:
        coords = "\n".join(f"{p[0]},{p[1]},{p[2]}" for p in segs[0])
        geom = f"<LineString><coordinates>\n{coords}\n</coordinates></LineString>"
    else:
        lines = "".join(
            "<LineString><coordinates>\n" + "\n".join(f"{p[0]},{p[1]},{p[2]}" for p in seg) + "\n</coordinates></LineString>"
            for seg in segs
        )
        geom = f"<MultiGeometry>{lines}</MultiGeometry>"
    xml = (
        '<?xml version="1.0" encoding="UTF-8"?>\n'
        '<kml xmlns="http://www.opengis.net/kml/2.2">'
        f"<Document><name>{name}</name><Placemark><name>{name}</name>"
        f"<description>{desc}</description>{geom}</Placemark></Document></kml>\n"
    )
    return xml.encode("utf-8")


def attach_route_scenery(conn, public_id: str, route_db_id: int):
    folder = ROOT / "assets" / "scenery"
    cat_path = folder / "catalog.json"
    if not cat_path.is_file():
        return
    catalog = json.loads(cat_path.read_text(encoding="utf-8"))
    photos = [p for p in catalog if public_id in p.get("routes", [])]
    for order, photo in enumerate(photos):
        largest = max(photo["variants"], key=lambda v: v["width"])
        master = (folder / largest["file"]).read_bytes()
        digest = sha256(master).hexdigest()
        existing = conn.execute("SELECT id FROM wg_media_asset WHERE sha256 = %s", (digest,)).fetchone()
        if existing:
            asset_id = existing["id"]
        else:
            mime = "image/webp" if largest["file"].endswith(".webp") else "image/jpeg"
            orig_key = f"original/images/{digest}/{largest['file']}"
            put_object(orig_key, master, mime, public=False)
            asset_id = conn.execute("""
                INSERT INTO wg_media_asset (original_key, sha256, author, source_url, license_url, changes, approved)
                VALUES (%s, %s, %s, %s, %s, %s, true)
                ON CONFLICT (sha256) DO UPDATE SET approved = true
                RETURNING id
            """, (orig_key, digest, photo["author"], photo["sourceUrl"], photo["licenseUrl"], photo["changes"])).fetchone()["id"]
            for variant in photo["variants"]:
                body = (folder / variant["file"]).read_bytes()
                key = f"images/{digest}/{variant['file']}"
                vmime = "image/webp" if variant["file"].endswith(".webp") else "image/jpeg"
                put_object(key, body, vmime, public=True)
                conn.execute("""
                    INSERT INTO wg_media_variant VALUES (%s, %s, %s, %s)
                    ON CONFLICT (media_asset_id, width) DO UPDATE SET height = excluded.height, object_key = excluded.object_key
                """, (asset_id, variant["width"], variant["height"], key))
        match = photo.get("match", "nearby")
        if match not in ("trailhead", "along_route", "nearby"):
            match = "nearby"
        caption_prefix = {"trailhead": "起终点景观", "along_route": "沿线实景", "nearby": "目的地参考景观"}[match]
        conn.execute("""
            INSERT INTO wg_route_media VALUES (%s, %s, %s, %s, %s, %s, true)
            ON CONFLICT (route_id, media_asset_id) DO UPDATE SET
                sort_order = excluded.sort_order, alt = excluded.alt,
                caption = excluded.caption, location_match = excluded.location_match, published = true
        """, (route_db_id, asset_id, order, photo["place"], f"{caption_prefix} · {photo['place']}", match))


def parse_local_gpx_segments(gpx_path: Path) -> list[list[list[float]]]:
    import xml.etree.ElementTree as ET
    root = ET.fromstring(gpx_path.read_text(encoding="utf-8"))
    segs: list[list[list[float]]] = []
    for seg_el in root.iter():
        if not seg_el.tag.lower().endswith("trkseg"):
            continue
        pts: list[list[float]] = []
        for pt in seg_el:
            if not pt.tag.lower().endswith("trkpt"):
                continue
            lat = float(pt.attrib["lat"])
            lon = float(pt.attrib["lon"])
            ele = None
            for child in pt:
                if child.tag.lower().endswith("ele") and child.text:
                    ele = float(child.text.strip())
                    break
            pts.append([lon, lat, ele] if ele is not None else [lon, lat])
        if len(pts) >= 2:
            segs.append(pts)
    return segs


def query_osm_public_traces(item: dict) -> list[list[list[float]]]:
    """Fetch genuine community-recorded public GPS traces directly from OpenStreetMap /traces API."""
    import xml.etree.ElementTree as ET
    cache_path = DATA / "osm-traces-cache.json"
    cached: dict[str, list] = {}
    if cache_path.is_file():
        try:
            cached = json.loads(cache_path.read_text(encoding="utf-8"))
        except Exception:
            cached = {}

    pid = item["public_id"]
    if pid not in cached:
        s, w, n, e = item["osm_traces_bbox"]
        url = f"https://api.openstreetmap.org/api/0.6/trackpoints?bbox={w},{s},{e},{n}&page=0"
        print(f"Fetching OSM public GPS traces (/traces) for {pid}: {url}")
        req = urllib.request.Request(url, headers={"User-Agent": "WalkEarth-OSM-Traces/2.2 (https://yueyaogu.top/walkearth)"})
        raw_segs: list[list[list[float]]] = []
        for attempt in range(4):
            try:
                xml_bytes = urllib.request.urlopen(req, timeout=30).read()
                root = ET.fromstring(xml_bytes)
                for seg_el in root.iter():
                    if not seg_el.tag.lower().endswith("trkseg"):
                        continue
                    pts: list[list[float]] = []
                    for pt in seg_el:
                        if not pt.tag.lower().endswith("trkpt"):
                            continue
                        lat = round(float(pt.attrib["lat"]), 6)
                        lon = round(float(pt.attrib["lon"]), 6)
                        # Drop GPS teleportation spikes (> 1.5 km single jump)
                        if pts and haversine_m(pts[-1], [lon, lat]) > 1500:
                            if len(pts) >= 8:
                                raw_segs.append(pts)
                            pts = [[lon, lat]]
                        else:
                            pts.append([lon, lat])
                    if len(pts) >= 8:
                        raw_segs.append(pts)
                break
            except Exception as exc:
                print(f"  OSM traces retry {attempt + 1}: {exc}")
                time.sleep(2 * (attempt + 1))

        # Keep cleanest hiking segments (between 0.5 km and 35 km, prefer richest GPS recording)
        valid = [seg for seg in raw_segs if 500 <= seg_length_m(seg) <= 35000]
        valid.sort(key=lambda seg: (seg_length_m(seg), len(seg)), reverse=True)
        chosen = valid[:3] or sorted(raw_segs, key=len, reverse=True)[:2]
        # Downsample if overly dense (1Hz GPS traces)
        out_segs = []
        for seg in chosen:
            if len(seg) > 600:
                stride = math.ceil(len(seg) / 450)
                ds = seg[::stride]
                if ds[-1] != seg[-1]:
                    ds.append(seg[-1])
                out_segs.append(ds)
            else:
                out_segs.append(seg)
        cached[pid] = out_segs
        cache_path.parent.mkdir(parents=True, exist_ok=True)
        cache_path.write_text(json.dumps(cached, ensure_ascii=False), encoding="utf-8")
        time.sleep(1.0)

    return cached.get(pid, [])


def main():
    all_items = [*CURATED_OSM_ROUTES, *EXTRA_CHINA_OSM_ROUTES, *GLOBAL_OSM_ROUTES]
    from_local = "--from-local" in sys.argv
    track_dir = ROOT / "assets" / "tracks" / "osm"
    track_dir.mkdir(parents=True, exist_ok=True)
    local_catalog = {}
    if from_local:
        cat_path = track_dir / "catalog.json"
        if not cat_path.is_file():
            raise SystemExit(f"missing {cat_path} for --from-local import")
        local_catalog = {row["id"]: row for row in json.loads(cat_path.read_text(encoding="utf-8"))}
        relations = {}
    else:
        rel_ids = [item["osm_relation"] for item in all_items if "osm_relation" in item]
        relations = query_overpass_relations(rel_ids)

    catalog_rows = []

    with psycopg.connect(DATABASE_URL, row_factory=dict_row, autocommit=True) as conn:
        migrate(conn)
        conn.execute("""
            UPDATE wg_route
            SET source_route_id = 'bbox-' || public_id
            WHERE source = 'osm' AND source_route_id LIKE 'way-%'
        """)
        for item in all_items:
            public_id = item["public_id"]
            country_code = item.get("country_code", "CN")
            country = item.get("country", "中国")
            admin_region = item["admin_region"]
            city = item["city"]
            location = f"{country} · {admin_region} · {city}"
            base_credit = OSM_TRACE_CREDIT if "osm_traces_bbox" in item else OSM_CREDIT
            credit = f"{base_credit} 海拔由 {ELEVATION_SOURCE} 采样估算。"

            if from_local:
                row_meta = local_catalog.get(public_id)
                gpx_file = track_dir / f"{public_id}.gpx"
                kml_file = track_dir / f"{public_id}.kml"
                if not row_meta or not gpx_file.is_file() or not kml_file.is_file():
                    print(f"SKIP {public_id}: local OSM files missing")
                    continue
                segs_3d = parse_local_gpx_segments(gpx_file)
                gpx_bytes = gpx_file.read_bytes()
                kml_bytes = kml_file.read_bytes()
                source_url = row_meta.get("sourceUrl", "https://www.openstreetmap.org/")
                source_route_id = str(row_meta.get("osmRelation") or row_meta.get("osmWay") or public_id)
                metrics = {
                    "distance_km": row_meta["distance"],
                    "gain": row_meta["gain"],
                    "duration": row_meta["duration"],
                    "elevationRange": row_meta["elevationRange"],
                    "elevationSource": row_meta.get("elevationSource", ELEVATION_SOURCE),
                }
            else:
                if "osm_relation" in item:
                    rid = item["osm_relation"]
                    rel = relations.get(rid)
                    if not rel:
                        print(f"SKIP {public_id}: OSM relation {rid} missing")
                        continue
                    raw_segs = stitch_osm_ways(rel)
                    source_url = f"https://www.openstreetmap.org/relation/{rid}"
                    source_route_id = str(rid)
                elif "osm_traces_bbox" in item:
                    raw_segs = query_osm_public_traces(item)
                    if not raw_segs:
                        print(f"SKIP {public_id}: no OSM public GPS traces in bbox")
                        continue
                    s, w, n, e = item["osm_traces_bbox"]
                    source_url = f"https://www.openstreetmap.org/traces#map=13/{(s + n) / 2:.4f}/{(w + e) / 2:.4f}"
                    source_route_id = f"trace-{public_id}"
                else:
                    raw_segs, primary_way_id = query_overpass_bbox_ways(item)
                    if not raw_segs:
                        print(f"SKIP {public_id}: no OSM ways in bbox")
                        continue
                    source_url = f"https://www.openstreetmap.org/way/{primary_way_id}" if primary_way_id else "https://www.openstreetmap.org/"
                    source_route_id = f"bbox-{public_id}"

                segs_3d, metrics = enrich_segments_with_dem(raw_segs)
                # Normalize summit->base OSM mountain climbs into natural trailhead->summit uphill direction
                lo, hi = metrics["elevationRange"]
                if (hi - lo) > 300 and metrics["gain"] < (hi - lo) * 0.55:
                    rev_raw = [list(reversed(seg)) for seg in reversed(raw_segs)]
                    segs_rev, metrics_rev = enrich_segments_with_dem(rev_raw)
                    if metrics_rev["gain"] > metrics["gain"]:
                        segs_3d, metrics = segs_rev, metrics_rev
                gpx_bytes = build_gpx(item["name"], credit, segs_3d)
                kml_bytes = build_kml(item["name"], credit, segs_3d)
                (track_dir / f"{public_id}.gpx").write_bytes(gpx_bytes)
                (track_dir / f"{public_id}.kml").write_bytes(kml_bytes)

            geometry = {"type": "MultiLineString", "coordinates": segs_3d}
            geojson_bytes = json.dumps(
                {"type": "Feature", "geometry": geometry, "properties": {
                    "name": item["name"], "credit": credit, "sourceUrl": source_url,
                    "elevationSource": metrics["elevationSource"],
                    "country": country, "adminRegion": admin_region, "city": city,
                }},
                ensure_ascii=False, separators=(",", ":"),
            ).encode("utf-8")

            digest = sha256(gpx_bytes + sha256(kml_bytes).digest()).hexdigest()
            prefix = f"tracks/{public_id}/{digest}"
            files = {
                "gpx": (gpx_bytes, "application/gpx+xml"),
                "kml": (kml_bytes, "application/vnd.google-earth.kml+xml"),
                "geojson": (geojson_bytes, "application/geo+json"),
            }
            downloads = {fmt: f"{prefix}/track.{fmt}" for fmt in files}
            original = f"original/{prefix}/track.gpx"

            point_count = sum(len(s) for s in segs_3d)
            meta = {
                "sourceUrl": source_url,
                "credit": credit,
                "countryCode": country_code,
                "country": country,
                "adminRegion": admin_region,
                "province": admin_region,
                "location": location,
                "grade": item["grade"],
                "distance": metrics["distance_km"],
                "gain": metrics["gain"],
                "duration": metrics["duration"],
                "elevationRange": metrics["elevationRange"],
                "elevationSource": metrics["elevationSource"],
                "featured": item["featured"],
                "tags": item["tags"],
                "start": item["start"],
                "end": item["end"],
                "desc": item["desc"],
                "highlights": item["highlights"],
            }
            search_text = " ".join([
                country, admin_region, city, item["name"], location,
                item["start"], item["end"], *item["tags"],
            ])

            with conn.transaction():
                row = conn.execute("""
                    INSERT INTO wg_route (
                        public_id, source, source_route_id, name,
                        country_code, country, admin_region, city,
                        difficulty, search_text, details,
                        distance_km, gain_m, duration_h, elevation_source, published, updated_at
                    )
                    VALUES (%s, 'osm', %s, %s, %s, %s, %s, %s, %s, %s, %s, %s, %s, %s, %s, true, now())
                    ON CONFLICT (public_id) DO UPDATE SET
                        source = excluded.source, source_route_id = excluded.source_route_id,
                        name = excluded.name,
                        country_code = excluded.country_code, country = excluded.country,
                        admin_region = excluded.admin_region, city = excluded.city,
                        difficulty = excluded.difficulty, search_text = excluded.search_text,
                        details = excluded.details, distance_km = excluded.distance_km,
                        gain_m = excluded.gain_m, duration_h = excluded.duration_h,
                        elevation_source = excluded.elevation_source, published = true, updated_at = now()
                    RETURNING id
                """, (
                    public_id, source_route_id, item["name"],
                    country_code, country, admin_region, city,
                    item["difficulty"], search_text, Jsonb(meta),
                    metrics["distance_km"], metrics["gain"],
                    metrics["duration"], metrics["elevationSource"],
                )).fetchone()
                route_db_id = row["id"]

                if not conn.execute(
                    "SELECT 1 FROM wg_route_track WHERE route_id = %s AND sha256 = %s",
                    (route_db_id, digest),
                ).fetchone():
                    put_object(original, gpx_bytes, files["gpx"][1], public=False)
                    for fmt, (body, mime) in files.items():
                        put_object(downloads[fmt], body, mime, public=True)
                    conn.execute("""
                        INSERT INTO wg_route_track
                            (route_id, version, input_crs, sha256, point_count, original_key, download_keys, preview)
                        VALUES (%s, (SELECT coalesce(max(version), 0) + 1 FROM wg_route_track WHERE route_id = %s),
                            'WGS-84', %s, %s, %s, %s, ST_Multi(ST_Force2D(ST_Simplify(ST_GeomFromGeoJSON(%s), 0.00008, true))))
                    """, (
                        route_db_id, route_db_id, digest, point_count,
                        original, Jsonb(downloads), json.dumps(geometry),
                    ))
                attach_route_scenery(conn, public_id, route_db_id)

            catalog_rows.append({
                "id": public_id,
                "source": "osm",
                "osmRelation": item.get("osm_relation"),
                "osmWay": source_route_id if "osm_relation" not in item else None,
                "sourceUrl": source_url,
                "credit": credit,
                "countryCode": country_code,
                "country": country,
                "adminRegion": admin_region,
                "province": admin_region,
                "city": city,
                "location": location,
                "name": item["name"],
                "start": item["start"],
                "end": item["end"],
                "difficulty": item["difficulty"],
                "grade": item["grade"],
                "featured": item["featured"],
                "distance": metrics["distance_km"],
                "gain": metrics["gain"],
                "duration": metrics["duration"],
                "elevationRange": metrics["elevationRange"],
                "elevationSource": metrics["elevationSource"],
                "tags": item["tags"],
                "desc": item["desc"],
                "highlights": item["highlights"],
                "pointCount": point_count,
                "segmentCount": len(segs_3d),
                "bbox": bbox_of(segs_3d),
                "preview": simplify_preview(segs_3d, 36),
            })
            print(f"OK {public_id:20s} [{admin_region}·{city}] {metrics['distance_km']:5.1f} km, +{metrics['gain']:4d} m, {len(segs_3d)} segs, {point_count} pts")

    out_json = ROOT / "assets" / "tracks" / "osm" / "catalog.json"
    if not from_local:
        out_json.write_text(json.dumps(catalog_rows, ensure_ascii=False, indent=2) + "\n", encoding="utf-8")
    print(f"DONE: Published {len(catalog_rows)} real OSM trails across {len({r['adminRegion'] for r in catalog_rows})} regions -> PostgreSQL")


if __name__ == "__main__":
    main()
