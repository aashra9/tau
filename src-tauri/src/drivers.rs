/// Reads one JSON request per line, executes it in a shared namespace, and
/// replies with one JSON line. User stdin is redirected to /dev/null so code
/// cannot consume the protocol stream.
pub const KERNEL_DRIVER: &str = r#"
import sys, os, io, json, traceback, contextlib, threading

_requests = sys.stdin
sys.stdin = open(os.devnull, 'r')
_namespace = {'__name__': '__main__'}
_preparse = None
_write_lock = threading.Lock()
_MAX_CAPTURE = 1000000
_MAX_DISPLAY = 4000000
_displays = []

def _tau_display(_mime, _data):
    if sum(len(_item['data']) for _item in _displays) + len(_data) > _MAX_DISPLAY:
        return
    _displays.append({'mime': _mime, 'data': _data})
__TAU_PREAMBLE__

def _emit(_payload):
    with _write_lock:
        sys.__stdout__.write(json.dumps(_payload) + '\n')
        sys.__stdout__.flush()

class _Tee:
    def __init__(self, _capture, _stream):
        self._capture = _capture
        self._stream = _stream
    def write(self, _text):
        if not _text:
            return 0
        _room = _MAX_CAPTURE - self._capture.tell()
        if _room > 0:
            self._capture.write(_text[:_room])
        # Stream in bounded chunks: one huge write must not build a huge JSON
        # line in the child before the Rust side can truncate it.
        for _start in range(0, len(_text), 65536):
            _emit({'id': _current_id, 'partial': True, 'stream': self._stream,
                   'text': _text[_start:_start + 65536]})
        return len(_text)
    def flush(self):
        pass

def _tau_exec(_code, _label):
    if _preparse is not None:
        _code = _preparse(_code)
    exec(compile(_code, _label, 'exec'), _namespace)

_current_id = ''
for _line in _requests:
    try:
        _request = json.loads(_line)
    except Exception:
        continue
    _current_id = _request.get('id', '')
    _displays = []
    _out, _err = io.StringIO(), io.StringIO()
    _ok = True
    try:
        with contextlib.redirect_stdout(_Tee(_out, 'stdout')), contextlib.redirect_stderr(_Tee(_err, 'stderr')):
            _tau_exec(_request.get('code', ''), _request.get('label', '<cell>'))
    except BaseException:
        _ok = False
        _type, _value, _tb = sys.exc_info()
        while _tb is not None and _tb.tb_frame.f_code.co_filename == '<string>':
            _tb = _tb.tb_next
        traceback.print_exception(_type, _value, _tb, file=_err)
    _emit({'id': _current_id, 'ok': _ok, 'stdout': _out.getvalue(), 'stderr': _err.getvalue(), 'displays': _displays})
"#;

/// Julia counterpart of `KERNEL_DRIVER`, used by Oscar cells. Requests are
/// length-prefixed (`TAU <id> <bytes>`) so the driver needs no JSON library;
/// responses are one JSON line with escaped stdout/stderr.
pub const JULIA_DRIVER: &str = r#"
using Base64

const TAU_IN = stdin
const TAU_OUT = stdout
const TAU_ERR = stderr
const TAU_MAX_CAPTURE = 2_000_000
const TAU_SHOW_VALUES = get(ENV, "TAU_SHOW_VALUES", "0") == "1"
const TAU_WRITE_LOCK = ReentrantLock()
# User code must not consume the protocol stream.
redirect_stdin(devnull)

function tau_json_string(text::AbstractString)
    io = IOBuffer()
    print(io, '"')
    for c in text
        if c == '"' || c == '\\'
            print(io, '\\', c)
        elseif c == '\n'
            print(io, "\\n")
        elseif c == '\r'
            print(io, "\\r")
        elseif c == '\t'
            print(io, "\\t")
        elseif Int(c) < 0x20
            print(io, "\\u", lpad(string(UInt16(c), base = 16), 4, '0'))
        else
            print(io, c)
        end
    end
    print(io, '"')
    String(take!(io))
end

function tau_respond(id::AbstractString, ok::Bool, out::AbstractString, err::AbstractString, displays)
    println(
        TAU_OUT,
        "{\"id\":", tau_json_string(id), ",\"ok\":", ok ? "true" : "false",
        ",\"stdout\":", tau_json_string(out),
        ",\"stderr\":", tau_json_string(err),
        ",\"displays\":", tau_displays_json(displays), "}",
    )
    flush(TAU_OUT)
end

struct TauDisplay <: AbstractDisplay end
const TAU_DISPLAYS = Tuple{String, String}[]
# Bound rich displays so a loop of large plots cannot exhaust memory.
const TAU_MAX_DISPLAY = 4_000_000
const TAU_DISPLAY_TOTAL = Ref(0)

function tau_push_display(mime::String, bytes::Vector{UInt8})
    data = startswith(mime, "text/") ? String(copy(bytes)) : base64encode(bytes)
    TAU_DISPLAY_TOTAL[] + length(data) > TAU_MAX_DISPLAY && return
    TAU_DISPLAY_TOTAL[] += length(data)
    push!(TAU_DISPLAYS, (mime, data))
end

function Base.display(::TauDisplay, x)
    for mime in ("text/latex", "image/png", "image/svg+xml", "text/html")
        if showable(mime, x)
            io = IOBuffer()
            try
                show(io, MIME(mime), x)
                tau_push_display(mime, take!(io))
                return
            catch
            end
        end
    end
    if showable("text/plain", x)
        show(stdout, MIME("text/plain"), x)
        println(stdout)
    end
end

pushdisplay(TauDisplay())

function tau_displays_json(displays)
    io = IOBuffer()
    print(io, '[')
    for (index, (mime, data)) in enumerate(displays)
        index > 1 && print(io, ',')
        print(io, "{\"mime\":", tau_json_string(mime), ",\"data\":", tau_json_string(data), "}")
    end
    print(io, ']')
    String(take!(io))
end

# Keep reading so the writer never blocks, but stop storing past the cap.
function tau_store(buffer, data)
    room = TAU_MAX_CAPTURE - position(buffer)
    room > 0 && write(buffer, data[1:min(length(data), room)])
end

# Forward complete lines to the UI as they arrive, so long cells feel live.
function tau_emit_partial(id::AbstractString, name::AbstractString, text::AbstractString)
    isempty(text) && return
    lock(TAU_WRITE_LOCK) do
        println(
            TAU_OUT,
            "{\"id\":", tau_json_string(id), ",\"partial\":true,\"stream\":", tau_json_string(name),
            ",\"text\":", tau_json_string(text), "}",
        )
        flush(TAU_OUT)
    end
end

function tau_feed_lines!(line, bytes, id, name)
    for byte in bytes
        push!(line, byte)
        if byte == 0x0A
            tau_emit_partial(id, name, String(copy(line)))
            empty!(line)
        end
    end
end

# Stops at a marker instead of waiting for EOF: precompilation subprocesses
# can inherit the pipe and keep it open.
function tau_read_until(stream, marker::Vector{UInt8}, id, name)
    buffer = IOBuffer()
    pending = UInt8[]
    line = UInt8[]
    while true
        data = readavailable(stream)
        isempty(data) && break
        append!(pending, data)
        index = findfirst(marker, pending)
        if index !== nothing
            stop = first(index) - 1
            tau_feed_lines!(line, pending[1:stop], id, name)
            tau_store(buffer, pending[1:stop])
            break
        end
        # Keep a tail in case the marker spans two reads.
        keep = min(length(pending), length(marker) - 1)
        emit = length(pending) - keep
        if emit > 0
            tau_feed_lines!(line, pending[1:emit], id, name)
            tau_store(buffer, pending[1:emit])
            deleteat!(pending, 1:emit)
        end
    end
    isempty(line) || tau_emit_partial(id, name, String(copy(line)))
    String(take!(buffer))
end

function tau_run_cell(id::AbstractString, code::AbstractString)
    empty!(TAU_DISPLAYS)
    TAU_DISPLAY_TOTAL[] = 0
    marker = collect(codeunits("TAU_END_$(time_ns())"))
    out_read, out_write = redirect_stdout()
    err_read, err_write = redirect_stderr()
    out_task = @async tau_read_until(out_read, marker, id, "stdout")
    err_task = @async tau_read_until(err_read, marker, id, "stderr")
    ok = true
    try
        value = Base.include_string(Main, code, "<tau cell>")
        if TAU_SHOW_VALUES && value !== nothing
            # The value's show methods were defined in this cell; bypass the
            # driver frame's older world age.
            Base.invokelatest(display, TauDisplay(), value)
        end
    catch exception
        ok = false
        showerror(stderr, exception, catch_backtrace())
        println(stderr)
    finally
        write(out_write, marker)
        write(err_write, marker)
        redirect_stdout(TAU_OUT)
        redirect_stderr(TAU_ERR)
        close(out_write)
        close(err_write)
    end
    tau_respond(id, ok, fetch(out_task), fetch(err_task), TAU_DISPLAYS)
end

function tau_main()
    while !eof(TAU_IN)
        header = readline(TAU_IN)
        parts = split(header)
        length(parts) < 3 && continue
        count = tryparse(Int, parts[3])
        count === nothing && continue
        tau_run_cell(String(parts[2]), String(read(TAU_IN, count)))
    end
end

tau_main()
"#;

/// Sage setup: import the Sage library, use its preparser, and route
/// `show()` and the rich display manager through Tau's display channel so
/// plots become images or interactive 3D scenes and math becomes rendered
/// LaTeX instead of plain text.
pub const SAGE_PREAMBLE: &str = r#"
exec('from sage.all import *', _namespace)
from sage.repl.preparse import preparse as _preparse

def _tau_threejs_scene(_obj, **_options):
    # The Sage three.js template is a full HTML page whose inline scripts
    # cannot run inside Tau (the app's CSP forbids inline script). Send the
    # scene description as data instead and let Tau's own viewer draw it.
    import json
    try:
        _opts = _obj._process_viewing_options(dict(_options))
        _reprs = {'point': [], 'line': [], 'text': [], 'surface': []}
        for _kind, _desc in _obj.threejs_repr(_obj.default_render_params()):
            _reprs.setdefault(_kind, []).append(_desc)
    except Exception:
        return None
    # Animated scenes need frame playback, which the native viewer does not
    # implement yet; fall back to a static image.
    if any(_desc.get('keyframe') is not None for _descs in _reprs.values() for _desc in _descs):
        return None
    _bounds = _obj.bounding_box()
    from sage.plot.colors import Color
    _style = _opts.get('axes_labels_style')
    if isinstance(_style, dict):
        _style = [_style, _style, _style]
    elif not (isinstance(_style, list) and len(_style) == 3):
        _style = None
    _ar = _opts.get('aspect_ratio', [1, 1, 1])
    if not isinstance(_ar, (list, tuple)) or len(_ar) != 3:
        _ar = [1, 1, 1]
    _auto = _opts.get('auto_scaling', [False, False, False])
    if not isinstance(_auto, (list, tuple)) or len(_auto) != 3:
        _auto = [False, False, False]
    _scene = {
        'options': {
            'aspectRatio': [float(_i) for _i in _ar],
            'autoScaling': [bool(_i) for _i in _auto],
            'axes': bool(_opts.get('axes', False)),
            'axesLabels': _opts.get('axes_labels', ['x', 'y', 'z']),
            'axesLabelsStyle': _style,
            'decimals': int(_opts.get('decimals', 2)),
            'frame': bool(_opts.get('frame', True)),
            'projection': _opts.get('projection', 'perspective'),
            'theme': _opts.get('theme', 'light'),
            'viewpoint': _opts.get('viewpoint', False),
        },
        'bounds': [
            {'x': float(_bounds[0][0]), 'y': float(_bounds[0][1]), 'z': float(_bounds[0][2])},
            {'x': float(_bounds[1][0]), 'y': float(_bounds[1][1]), 'z': float(_bounds[1][2])},
        ],
        'lights': [{'x': -5, 'y': 3, 'z': 0, 'color': Color(.5, .5, .5).html_color(), 'parent': 'camera'}],
        'ambient': {'color': Color(.5, .5, .5).html_color()},
        'texts': _reprs.get('text', []),
        'points': _reprs.get('point', []),
        'lines': _reprs.get('line', []),
        'surfaces': _reprs.get('surface', []),
    }
    try:
        return json.dumps(_scene)
    except Exception:
        return None

def _tau_render(_obj, **_options):
    import base64, tempfile
    from sage.plot.graphics import Graphics
    from sage.plot.plot3d.base import Graphics3d
    from sage.misc.latex import latex
    if isinstance(_obj, (list, tuple)):
        _results = [_tau_render(_item, **_options) for _item in _obj]
        return bool(_results) and all(_results)
    if isinstance(_obj, Graphics3d) and _options.get('viewer', 'threejs') == 'threejs':
        _scene = _tau_threejs_scene(_obj, **_options)
        if _scene:
            _tau_display('application/vnd.tau.scene3d+json', _scene)
            return True
    if isinstance(_obj, (Graphics, Graphics3d)):
        _fd, _name = tempfile.mkstemp(suffix='.png')
        os.close(_fd)
        try:
            try:
                _obj.save(_name, **_options)
            except TypeError:
                _obj.save(_name)
            with open(_name, 'rb') as _file:
                _tau_display('image/png', base64.b64encode(_file.read()).decode('ascii'))
            return True
        except Exception:
            return False
        finally:
            try:
                os.unlink(_name)
            except OSError:
                pass
    try:
        _tex = latex(_obj)
    except Exception:
        _tex = ''
    if _tex:
        _tau_display('text/latex', _tex)
        return True
    return False

def _tau_sage_show(*_objs, **_options):
    _original = _namespace.get('_tau_original_show')
    if not _objs:
        if _original is not None:
            _original()
        return
    for _obj in _objs:
        if not _tau_render(_obj, **_options) and _original is not None:
            _original(_obj, **_options)

_namespace['_tau_original_show'] = _namespace.get('show')
_namespace['show'] = _tau_sage_show
if 'pretty_print' in _namespace:
    _namespace['pretty_print'] = _tau_sage_show

# Graphics objects display themselves through the rich output manager, which
# falls back to plain text outside a notebook. Route those displays to Tau too.
from sage.repl.rich_output import get_display_manager as _get_display_manager
_tau_display_manager = _get_display_manager()
_tau_original_display_immediately = _tau_display_manager.display_immediately

def _tau_display_immediately(_obj, **rich_repr_kwds):
    from sage.plot.graphics import Graphics
    from sage.plot.plot3d.base import Graphics3d
    if isinstance(_obj, (Graphics, Graphics3d)) and _tau_render(_obj, **rich_repr_kwds):
        return
    return _tau_original_display_immediately(_obj, **rich_repr_kwds)

_tau_display_manager.display_immediately = _tau_display_immediately
"#;
