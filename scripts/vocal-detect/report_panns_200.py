"""Summarize a fixed-policy fresh benchmark and verify its sample counts."""
import json
from pathlib import Path
from collections import Counter

ROOT=Path(__file__).resolve().parents[2]
OUT=ROOT/'outputs/panns-benchmark-200'


def main():
    read=lambda name:json.loads((OUT/name).read_text(encoding='utf-8'))
    rows=read('results.json')
    summary=read('summary.json')
    samples=read('samples.json')
    assert Counter(r['referenceTag'] for r in rows)=={'on':100,'off':100}
    assert len({r['sha256'] for r in rows})==200
    old=json.loads((ROOT/'outputs/panns-benchmark-100/samples.json').read_text(encoding='utf-8'))['samples']
    assert not {r['trackId'] for r in rows}&{r['trackId'] for r in old}
    for label in ['on','off']:
        group=[r for r in rows if r['referenceTag']==label]
        assert len({r['trackId'] for r in group})==100
    m=summary['metrics'];timing=read('timing.json')
    lines=['# 新样本 100 On / 100 Off 本机测试','',
        '4 路下载、单模型常驻、4 个推理线程，边下载边检测；32 kHz 左右声道平均单声道、10 秒流式分块。没有响度归一化或连续时长条件。',
        '固定阈值：mean ≤0.004 为 Off；mean ≥0.03 为 On；灰区 mean≥0.01 且占比≥50% 为 On，其余待复核。占比门槛为每秒 Singing≥0.005，活跃为 RMS>−50 dBFS，尾秒按实际长度。未根据本批结果调参。',
        '', '| 网站参考标签 | 自动 On | 自动 Off | 待复核 |','|---|---:|---:|---:|']
    for label in ['on','off']:
        c=m['confusion'][label]
        lines.append(f'| {label}（100） | {c["on"]} | {c["off"]} | {c["review"]} |')
    lines += ['',f'合计 {m["automaticCount"]} 自动、{m["reviewCount"]} 待复核，自动结果与网站标签分歧 {m["wrongAutomaticCount"]} 首。',
        f'流水线总耗时 {timing["pipelineWallSeconds"]:.1f} 秒；累计单首检测耗时 {summary["processingSeconds"]:.1f} 秒，平均 {summary["processingSeconds"]/200:.2f} 秒/首；模型导入加载 {summary["modelLoadSeconds"]:.2f} 秒；Python 主进程峰值 {summary["peakPythonMemoryMiB"]:.1f} MiB（不含下载、FFmpeg 子进程）。',
        f'替补前下载失败或排除记录 {len(samples["failures"])} 条。同类 100 首歌曲去重，排除此前 20/100 测试歌曲、待审核、双标签、不可用、合集和明确和声标记。200 个压缩音频 SHA256 不同；没有文字和声标记不保证没有和声。','',
        '## 自动结果与网站标签分歧','', '| 歌曲 | 网站标签 | 模型判定 | mean | 占比 | 建议试听秒 |','|---|---|---|---:|---:|---|']
    for r in rows:
        if r['prediction']!='review' and r['prediction']!=r['referenceTag']:
            title=r['title'].replace('|','/')
            lines.append(f'| [{title}]({r["url"]}) | {r["referenceTag"]} | {r["prediction"]} | {r["mean"]:.6f} | {r["coverage"]:.1%} | {r["listenSeconds"]} |')
    if not m['wrongAutomaticCount']:
        lines.append('无自动标签分歧。')
    lines += ['', '## 待复核','', '| 歌曲 | 网站标签 | mean | 占比 |','|---|---|---:|---:|']
    for r in rows:
        if r['prediction']=='review':
            title=r['title'].replace('|','/')
            lines.append(f'| [{title}]({r["url"]}) | {r["referenceTag"]} | {r["mean"]:.6f} | {r["coverage"]:.1%} |')
    lines += ['', '参考标签未经独立人工核验。分歧可能来自模型误判、网站标签错误、隐藏和声或版本问题，需要试听核实。不能把自动一致率当成真实准确率。本次未启动原后台队列、未修改网站标签、未部署服务器。完整逐秒输出为 report.json，分歧和复核分别保存在 disagreements.json/csv 与 review.json/csv。']
    (OUT/'REPORT.md').write_text('\n'.join(lines)+'\n',encoding='utf-8')
    print('200-sample validation checks passed; REPORT.md saved')


if __name__=='__main__':
    main()
