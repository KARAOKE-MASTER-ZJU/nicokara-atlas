# 模型

`singing-mobilenetv2.onnx`：PANNs MobileNetV2（AudioSet 标注，mAP 0.383）转成的 ONNX，只保留第 27 类 Singing 的概率。输入 `audio`：`[批, 320000]`，32 kHz 单声道 float32，10 秒一段。由上一级目录的 `export_model.py` 生成。

权重来自 Kong, Q., Cao, Y., Iqbal, T., Wang, Y., Wang, W., & Plumbley, M. D.（2020）_PANNs: Large-Scale Pretrained Audio Neural Networks for Audio Pattern Recognition_，[Zenodo 3987831](https://zenodo.org/records/3987831)，以 [CC BY 4.0](https://creativecommons.org/licenses/by/4.0/) 发布；模型定义来自 [qiuqiangkong/audioset_tagging_cnn](https://github.com/qiuqiangkong/audioset_tagging_cnn)（MIT）。转换时只截取了输出，没有改动权重。
