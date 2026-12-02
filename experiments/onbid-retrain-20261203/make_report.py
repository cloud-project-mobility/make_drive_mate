"""Publish aggregate evidence and figures. No raw award IDs or private source files."""
import argparse
import hashlib
import json
from pathlib import Path
import sys

import numpy as np
import pandas as pd
import matplotlib
matplotlib.use("Agg")
import matplotlib.pyplot as plt

sys.path.insert(0, str(Path(__file__).resolve().parents[2] / "backend/scripts"))
from onbid_model import load_bundle, load_data, domestic_training_frame, service_support, FEATURES, build_evidence


def main():
    parser=argparse.ArgumentParser()
    parser.add_argument("--run", type=Path, required=True)
    parser.add_argument("--baseline", type=Path, required=True)
    parser.add_argument("--out", type=Path, required=True)
    args=parser.parse_args()
    args.out.mkdir(parents=True, exist_ok=True)
    comparison=json.loads((args.run/'retrain-run/comparison.json').read_text(encoding='utf-8'))
    corpus=json.loads((args.run/'auction-corpus-20261203.manifest.json').read_text(encoding='utf-8'))
    verification=json.loads((args.run/'verification/corpus-verification.json').read_text(encoding='utf-8'))
    all_events=load_data(args.run/'recent-source/processed/passenger_clean.csv')
    domestic,_=domestic_training_frame(all_events)
    events=all_events.loc[domestic.index].copy()
    seen=set()
    dirs={'baseline':args.baseline, 'candidate':args.run/'retrain-run/candidate'}
    bundles={name:load_bundle(path/'model_bundle.joblib') for name,path in dirs.items()}
    for path in dirs.values():
        for file in ('split_assignments.csv','excluded_boundary_groups.csv'):
            seen.update(pd.read_csv(path/file,dtype=str).vehicle_group_id)
    events=events.loc[~events.vehicle_group_id.isin(seen)]
    assert len(events)==comparison['rows']
    predicted={}; supported={}; target={}
    for name,bundle in bundles.items():
        xs=[]; masks=[]
        for i in range(len(events)):
            x=events.iloc[[i]][FEATURES].copy()
            reasons,_,_=service_support(x,bundle['reference_train'],bundle['metadata']['support_ranges'])
            xs.append(x);masks.append(not reasons)
        predicted[name]=bundle['model'].predict(pd.concat(xs))
        supported[name]=np.array(masks)
        ref=bundle['reference_train']; peers=ref[ref.model.eq('그랜저')]
        evidence=build_evidence(bundle,{'make':'현대','model':'그랜저','age_years':3,'model_year':2023,
             'fuel':'하이브리드','odometer_km':120144.7,'engine_cc':None},monthly_upkeep_krw=300000)
        target[name]={'status':evidence['status'],'same_model_training_rows':len(peers),
            'age_min':float(peers.age_years.min()),'age_max':float(peers.age_years.max()),
            'fuel_values':peers.fuel.value_counts().to_dict(),'reasons':evidence['defer_reasons'],'warnings':evidence['warnings']}
    actual=events.price_krw.to_numpy()
    common=supported['baseline'] & supported['candidate']
    errors={name:np.abs(actual-value)/10000 for name,value in predicted.items()}
    groups=events.vehicle_group_id.to_numpy()
    unique=np.unique(groups)
    diff=errors['baseline']-errors['candidate']
    sums=np.array([diff[groups==g].sum() for g in unique]); counts=np.array([(groups==g).sum() for g in unique])
    rng=np.random.default_rng(42); idx=rng.integers(0,len(unique),(5000,len(unique)))
    bootstrap=sums[idx].sum(axis=1)/counts[idx].sum(axis=1)
    extra={'paired_mae_reduction_manwon':float(diff.mean()),
           'cluster_bootstrap_95pct_ci_manwon':np.quantile(bootstrap,[.025,.975]).tolist(),
           'bootstrap_repetitions':5000,'vehicle_groups':len(unique),
           'common_supported_rows':int(common.sum()),
           'common_supported_mae_manwon':{name:float(value[common].mean()) for name,value in errors.items()},
           'target_vehicle_support':target}
    live_path = args.out / 'live-gpt.json'
    checks_path = args.out / 'automated-tests.json'
    summary={'comparison':comparison,'paired_analysis':extra,'corpus':corpus,'data_verification':verification,
             'live_gpt':json.loads(live_path.read_text(encoding='utf-8-sig')) if live_path.exists()
                        else {'status':'not_run','maximum_authorized_calls':6},
             'automated_tests':json.loads(checks_path.read_text(encoding='utf-8-sig')) if checks_path.exists()
                               else {'status':'not_recorded'}}
    (args.out/'results.json').write_text(json.dumps(summary,ensure_ascii=False,indent=2),encoding='utf-8')
    plt.rcParams.update({'font.family':'Malgun Gothic','axes.unicode_minus':False})
    fig,axes=plt.subplots(1,3,figsize=(12,4.6))
    labels=['기존 모델','재학습 후보']; colors=['#90A2BF','#2452E5']
    keys=['baseline','candidate']
    metrics=[('평균 절대오차 (만원)',[comparison['models'][k]['all_before_deferral']['mae_manwon'] for k in keys]),
             ('WAPE (%)',[comparison['models'][k]['all_before_deferral']['wape_pct'] for k in keys]),
             ('가격 보류율 (%)',[100*comparison['models'][k]['deferred_rows']/comparison['rows'] for k in keys])]
    for ax,(title,values) in zip(axes,metrics):
        bars=ax.bar(labels,values,color=colors,width=.55)
        ax.bar_label(bars,labels=[f'{v:.1f}' for v in values],padding=5)
        ax.set_title(title);ax.set_ylim(0,max(values)*1.23);ax.spines[['top','right']].set_visible(False)
    fig.suptitle('동일 신규 낙찰 32건 비교 · 2026-11-04~12-02',fontsize=14)
    fig.text(.5,.015,'작은 표본의 탐색 결과 · 차령·연료별 정확도나 소비자 시세를 보장하지 않음',ha='center',fontsize=10)
    fig.tight_layout(rect=[0,.05,1,.93]);fig.savefig(args.out/'model-comparison.png',dpi=170);plt.close(fig)
    print(json.dumps(extra,ensure_ascii=False,indent=2))


if __name__=='__main__': main()
