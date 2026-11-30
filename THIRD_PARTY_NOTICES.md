# Licenças de terceiros

O Grand Tracker Auto inclui os seguintes modelos de terceiros em `GrandTrackerAuto/engine/models/`:

## YOLOX-nano (`yolox_nano.onnx`)

- Projeto: https://github.com/Megvii-BaseDetection/YOLOX
- Licença: Apache License 2.0
- Texto completo da licença: https://github.com/Megvii-BaseDetection/YOLOX/blob/main/LICENSE

## YuNet (`yunet.onnx`)

- Projeto: https://github.com/ShiqiYu/libfacedetection.train
- Licença: MIT License
- Texto completo da licença: https://github.com/ShiqiYu/libfacedetection.train/blob/master/LICENSE

## SFace (`sface.onnx`, versão int8 do OpenCV Zoo)

- Projeto: https://github.com/opencv/opencv_zoo/tree/main/models/face_recognition_sface
- Licença: Apache License 2.0
- Usado para comparar rostos e não confundir o alvo com outra pessoa.

Bibliotecas usadas em tempo de execução (instaladas pelos instaladores `instalar_Windows.bat` e `instalar_MacOS.command`):

- OpenCV (`opencv-python`): Apache License 2.0
- NumPy: BSD 3-Clause License
