"""Read local transport coordinates, never credentials or browser data."""
import json
import os
from pathlib import Path
import re

def connection():
    config=Path.home()/".config/attention/reader-host.json"
    st=config.lstat()
    if config.is_symlink() or not config.is_file() or st.st_uid!=os.getuid() or st.st_mode&0o077:
        raise ValueError("local_reader_configuration")
    data=json.loads(config.read_text())
    user,host,key=(data[k] for k in ("user","host","identity"))
    if (not re.fullmatch("[a-z_][a-z0-9_-]{0,30}",user) or user=="root" or
        not re.fullmatch("[A-Za-z0-9][A-Za-z0-9.-]{0,252}",host) or
        not re.fullmatch("[A-Za-z0-9_][A-Za-z0-9_.-]{0,120}",key)):
        raise ValueError("local_reader_configuration")
    return {"user":user,"target":user+"@"+host,"identity":str(Path.home()/".ssh"/key),
            "home":"/home/"+user+"/.local/state/attention"}

def worksheet():
    return Path(os.environ.get("ATTENTION_READER_FIXTURES",Path.home()/".config/attention/fixtures.csv")).expanduser()
